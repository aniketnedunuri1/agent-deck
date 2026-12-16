import tempfile
import unittest
from pathlib import Path
from review import DAY, run

class Test(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home=Path(tmp.name)
        self.now=1797458000
        for name in ('handoff','ship'):
            path=self.home/'.agents/skills'/name/'SKILL.md'
            path.parent.mkdir(parents=True)
            path.write_text('original')
        self.skill=self.home/'.agents/skills/ship/SKILL.md'

    def hits(self,a='push it',b='is it live'):
        return [('Claude',str(i),phrase,self.now-i*DAY+j-1,str(i%2))
                for i in range(4) for j,phrase in enumerate([a+' private'+str(i),b])]

    def scan(self,rows):
        return run(self.home,'scan',[],self.now,rows)['items']

    def test_noise(self):
        for rows in [self.hits(b='thanks'),self.hits(a='status'),self.hits()[:6],
                     [(a,'one',s,t,r) for a,k,s,t,r in self.hits()],
                     [(a,k,s,t,'single') for a,k,s,t,r in self.hits()],
                     [(a,k,s,self.now,r) for a,k,s,t,r in self.hits()],
                     [(a,k,s.split(' private')[0],t,r) for a,k,s,t,r in self.hits()],
                     [(a,k,s,t-15*DAY,r) for a,k,s,t,r in self.hits()]]:
            self.assertEqual(self.scan(rows),[])
        self.skill.write_text('Include a rollout owner')
        self.assertEqual(self.scan(self.hits()),[])

    def test_multiple(self):
        rows=self.hits()+self.hits('handoff','already tried it')
        items=self.scan(rows)
        self.assertEqual(len(items),2)
        self.assertNotIn('private',str(items))
        self.assertEqual(self.skill.read_text(),'original')
        self.assertEqual(self.scan(rows),items)
        result=run(self.home,'dismiss',['handover',items[0]['token']],self.now)
        self.assertEqual(result['items'],items[1:])
        self.assertEqual(self.scan(rows),items[1:])
        args=['rollout',items[1]['token']]
        run(self.home,'approve',args,self.now)
        self.assertIn(items[1]['rule'],self.skill.read_text())
        self.assertEqual(self.scan(rows),[])
        with self.assertRaises(ValueError):
            run(self.home,'approve',args,self.now)

    def test_no_cooldown(self):
        item=self.scan(self.hits())[0]
        run(self.home,'dismiss',[item['id'],item['token']],self.now)
        self.assertEqual(self.scan(self.hits('handoff','already tried it'))[0]['id'],'handover')

    def test_stale(self):
        item=self.scan(self.hits())[0]
        self.skill.write_text('user edit')
        with self.assertRaises(ValueError):
            run(self.home,'approve',[item['id'],item['token']],self.now)
        self.assertEqual(self.skill.read_text(),'user edit')

    def test_daily(self):
        self.scan([])
        self.assertEqual(run(self.home,'daily',[],self.now+1,self.hits()),{})
        self.assertTrue(run(self.home,'daily',[],self.now+DAY,self.hits())['items'])

if __name__=='__main__':
    unittest.main()
