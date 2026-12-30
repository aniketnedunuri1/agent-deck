import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock,patch

release = runpy.run_path(str(Path(__file__).with_name("agent-deck-release")))["release"]

class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.previous = ["/srv/old-web","/srv/old-worker"]
        self.sha = "a"*40
        self.env = dict(STATE=self.root, ROOT=self.root, head=Mock(return_value=self.sha),
                        paths=Mock(return_value=self.previous),sql=Mock(return_value="0"),
                        ctl=Mock(),build=Mock(),stop_idle=Mock(return_value=True),
                        backup=Mock(),configure=Mock(),healthy=Mock())
        context = patch.dict(release.__globals__,self.env)
        context.start()
        self.addCleanup(context.stop)

    def test_busy_before_build(self):
        self.env["sql"].return_value="1"
        release()
        self.env["build"].assert_not_called()

    def test_busy_after_build(self):
        self.env["stop_idle"].return_value=False
        release()
        self.env["configure"].assert_not_called()
        self.assertFalse((self.root/"pending").exists())

    def test_newer_main(self):
        self.env["head"].side_effect=[self.sha,"b"*40]
        release()
        self.env["stop_idle"].assert_not_called()

    def test_unhealthy_release_restores_both_paths_and_blocks_retry(self):
        self.env["healthy"].side_effect=[RuntimeError("missing worker"),None]
        with self.assertRaises(RuntimeError):
            release()
        self.env["backup"].assert_called_once()
        self.env["configure"].assert_called_with(self.previous,False)
        release()
        self.env["build"].assert_called_once()

    def test_failed_backup_never_runs_new_release(self):
        self.env["backup"].side_effect=RuntimeError("invalid backup")
        with self.assertRaises(RuntimeError):
            release()
        self.env["configure"].assert_called_once_with(self.previous,False)

    def test_healthy_release_drains_then_reopens(self):
        release()
        target=[str(self.root/self.sha)]*2
        self.assertEqual([c.args for c in self.env["configure"].call_args_list],[(target,True),(target,False)])
        self.assertEqual(self.env["healthy"].call_count,2)
        self.assertFalse((self.root/"pending").exists())

if __name__=="__main__":
    unittest.main()
