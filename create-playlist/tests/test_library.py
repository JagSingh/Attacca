"""Tests for create_playlist.library, against a fake iCloud Drive (tests/fake_rclone.py).
Run from create-playlist/: python3 -m unittest discover tests
Needs no venv: the library does not use Textual."""
import os
import shutil
import stat
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from create_playlist import library as lib  # noqa: E402

R = "icloud:"
NFD = unicodedata.normalize("NFD", "01 - Prélude.flac")


class Library(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        drive = self.tmp / "drive"
        for p in ["Music/Classical/Bach/" + NFD, "Music/Classical/Bach/02 - Allemande.FLAC",
                  "Music/Classical/Bach/.DS_Store", "Music/Classical/Satie/Track 10.opus",
                  "Music/Classical/Satie/Track 2.opus", "Music/Classical/Satie/.hidden/x.mp3",
                  "Music/Classical/notes.txt", "Music/Jazz/So What.m4a", "Documents/memo.m4a",
                  "loose.mp3"]:
            (drive / p).parent.mkdir(parents=True, exist_ok=True)
            (drive / p).touch()
        (drive / ".Trash").mkdir()
        # "rclone" on PATH is the fake, reading this drive
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        shutil.copy(Path(__file__).parent / "fake_rclone.py", bin_dir / "rclone")
        (bin_dir / "rclone").chmod(stat.S_IRWXU)
        self.env = {k: os.environ.get(k)
                    for k in ("PATH", "FAKE_REMOTE", "FAKE_PASSWORD", "RCLONE_CONFIG_PASS")}
        os.environ.pop("FAKE_PASSWORD", None)
        os.environ.pop("RCLONE_CONFIG_PASS", None)
        os.environ["PATH"] = f"{bin_dir}{os.pathsep}{os.environ['PATH']}"
        os.environ["FAKE_REMOTE"] = str(drive)
        self.drive = drive

    def tearDown(self):
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp)

    def test_list_folder_one_level_hidden_and_non_audio_left_out(self):
        self.assertEqual(lib.list_folder(R, ""), (["Documents", "Music"], ["loose.mp3"]))
        self.assertEqual(lib.list_folder(R, "Music/Classical"),
                         (["Music/Classical/Bach", "Music/Classical/Satie"], []))
        self.assertEqual(lib.list_folder(R, "Music/Classical/Satie")[1],
                         ["Music/Classical/Satie/Track 2.opus", "Music/Classical/Satie/Track 10.opus"])

    def test_list_tracks_recursive_natural_order(self):
        self.assertEqual(lib.list_tracks(R, "Music/Classical"), [
            "Music/Classical/Bach/" + NFD, "Music/Classical/Bach/02 - Allemande.FLAC",
            "Music/Classical/Satie/Track 2.opus", "Music/Classical/Satie/Track 10.opus"])

    def test_rclone_errors_carry_rclones_message(self):
        with self.assertRaisesRegex(RuntimeError, "directory not found"):
            lib.list_folder(R, "Nope")

    def test_unlock_does_not_ask_when_the_config_is_open(self):
        self.assertTrue(lib.unlock(lambda again: self.fail("asked")))
        os.environ["FAKE_PASSWORD"] = os.environ["RCLONE_CONFIG_PASS"] = "right"
        self.assertTrue(lib.unlock(lambda again: self.fail("asked")))

    def test_unlock_asks_until_the_password_is_right_then_everything_works(self):
        os.environ["FAKE_PASSWORD"] = "right"
        with self.assertRaisesRegex(RuntimeError, "unable to decrypt configuration"):
            lib.list_folder(R, "")
        answers, asked = ["wrong", "", "right"], []
        self.assertTrue(lib.unlock(lambda again: asked.append(again) or answers.pop(0)))
        self.assertEqual(asked, [False, True, True])
        lib.write_playlist(R, "Music", "Evening", ["Music/Jazz/So What.m4a"])
        self.assertEqual(lib.read_playlist(R, "Music", "Evening"), ["Music/Jazz/So What.m4a"])

    def test_unlock_gives_up_after_three_tries(self):
        os.environ["FAKE_PASSWORD"] = "right"
        asked = []
        self.assertFalse(lib.unlock(lambda again: asked.append(again) or "wrong"))
        self.assertEqual(len(asked), 3)

    def test_save_folder_is_the_top_level_folder(self):
        self.assertEqual(lib.save_folder(["Music/Classical/Bach/a.flac", "Music/Jazz/b.m4a"]), "Music")
        self.assertEqual(lib.save_folder(["Music/a.mp3"]), "Music")
        self.assertIsNone(lib.save_folder(["Music/a.mp3", "Documents/b.m4a"]))
        self.assertIsNone(lib.save_folder(["loose.mp3", "Music/a.mp3"]))

    def test_playlist_text_paths_relative_to_the_top_folder(self):
        text = lib.playlist_text(["Music/Classical/Satie/Track 10.opus", "Music/Jazz/So What.m4a"], "Music")
        self.assertEqual(text, "#EXTM3U\n#EXTINF:-1,Track 10\nClassical/Satie/Track 10.opus\n"
                               "#EXTINF:-1,So What\nJazz/So What.m4a\n")

    def test_write_find_read_round_trip(self):
        tracks = ["Music/Classical/Satie/Track 10.opus", "Music/Classical/Bach/" + NFD, "Music/Jazz/So What.m4a"]
        lib.write_playlist(R, "Music", "Evening", tracks)
        self.assertTrue((self.drive / "Music/Evening.m3u8").is_file())
        for line in (self.drive / "Music/Evening.m3u8").read_text().splitlines():
            if not line.startswith("#"):
                self.assertTrue((self.drive / "Music" / line).is_file(), line)
        (self.drive / "Music/notes.txt").touch()
        self.assertEqual(lib.find_playlists(R, ["Documents", "Music", "Missing"]), [("Music", "Evening")])
        self.assertEqual(lib.read_playlist(R, "Music", "Evening"), tracks)
        self.assertTrue(lib.exists(R, "Music/Evening.m3u8"))
        self.assertFalse(lib.exists(R, "Music/Other.m3u8"))
        self.assertNotIn("Music/Evening.m3u8", lib.list_tracks(R, "Music"))

    def test_parse_playlist_written_by_other_players(self):
        text = "\ufeff#EXTM3U\r\n\r\n..\\Music\\Jazz\\So What.m4a\r\n./Jazz/So What.m4a\r\n" \
               "Classical/./Bach/01.flac\r\n/Music/Jazz/x.mp3\r\n../../above.mp3\r\n"
        self.assertEqual(lib.parse_playlist(text, "Music"),
                         ["Music/Jazz/So What.m4a", "Music/Classical/Bach/01.flac", "Music/Jazz/x.mp3"])

    def test_natural_and_at(self):
        self.assertEqual(sorted(["Track 10", "track 2", "Track 1"], key=lib.natural), ["Track 1", "track 2", "Track 10"])
        self.assertEqual(lib.at("icloud:", "Music"), "icloud:Music")
        self.assertEqual(lib.at("icloud:Base", "Music"), "icloud:Base/Music")
        self.assertEqual(lib.at("/home/jag/Music", "Jazz"), "/home/jag/Music/Jazz")


if __name__ == "__main__":
    unittest.main()
