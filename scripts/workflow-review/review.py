"""Local workflow review. Only counts and curated rules leave memory."""
import fcntl
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import NamedTuple

class Proposal(NamedTuple):
    skill: str
    title: str
    context: str
    followup: str
    evidence: str
    rule: str
    benefit: str
    covered: str

# Evidence requires related turns in the same session. Never turn user text into a rule.
RULES = {
    'handover': Proposal('handoff', 'Carry failed attempts into the next session',
        r'\b(handoff|pick up where|continue from|taking over|resume from)\b',
        r'already (?:tried|ruled out|tested)|stop (?:repeating|suggesting|trying) (?:that|the same)',
        'After resuming work, you had to point out approaches that had already been tried.',
        'When handing off unfinished work, record what failed, the evidence that ruled it out and what would justify retrying it.',
        'Look for fewer repeated attempts when a new agent takes over.',
        r'failed attempts?|what failed|ruled (?:it|them) out|unsuccessful approach'),
    'rollout': Proposal('ship', 'Keep ownership of release checks',
        r'\b(?:push|merge|deploy|ship)\b.{0,35}\b(?:it|this|main|that|pr|live|everything|changes)\b|^(?:push|merge|deploy|ship)$',
        r'(?:is|are|did|still|why|has|r we).{0,55}(?:live|deployed|running|roll[ e]?d? out|go through|old version|see the changes)|(?:did|have) (?:u|you) (?:push|merge|deploy)',
        'After requesting a release, you followed up to find out whether the change had actually reached its destination.',
        'When an authorized rollout is still pending at handoff, name the outstanding check, who will check it next and when. Include a direct link to the run where available. Never promise unattended monitoring unless it is scheduled.',
        'Look for fewer follow-ups asking who is checking a pending release.',
        r'who (?:will|should) check|rollout owner|owner.{0,40}next check'),
    'regression': Proposal('code-review', 'Turn repeat fixes into regression checks',
        r'\b(fix|debug|resolve|regression|bug)\b',
        r'\b(same (?:issue|error|bug|problem)|still (?:broken|not working|doesn.?t work|failing)|didn.?t fix|broke again|still getting the same)\b',
        'After asking for a fix, you reported the same failure again.',
        'When reviewing a repeat fix, look for a check that fails on the original revision and passes on the candidate with the same input. If missing, describe the smallest reproducible case and flag the gap.',
        'Look for fewer fixes reopened with the same symptom.',
        r'fails? on the original|red.green|fails? before.{0,45}pass'),
    'comparison': Proposal('project-status', 'Show what changed since the last check',
        r'\b(status|updates?|progress|how.s it going|how are we doing)\b',
        r'\b(what.s changed|what changed|anything (?:new|different)|since (?:then|last time)|any new updates|same as before|any progress since)\b',
        'After a status check, you asked for the difference from the previous update.',
        'For repeated status checks in one conversation, lead with changes since the last verified observation. If nothing changed, say so and identify the next meaningful milestone.',
        'Look for fewer requests to compare consecutive reports.',
        r'since the last|previous (?:update|observation)|since last'),
    'visual': Proposal('visual-qa', 'Agree on the visual direction before broad edits',
        r'\b(redesign|restyle|mockup|mock up|revamp|new design|change the layout)\b',
        r'(?:revert|undo|go back to|start over|scrap).{0,40}(?:look|design|layout|style|version|ui)|(?:hate|don.?t like).{0,20}(?:design|style|look|layout)',
        'Design work was followed by requests to undo or rethink the visual direction.',
        'For broad redesigns with an uncertain direction, preview one representative screen before applying the treatment across the project. Reuse an approved reference if one exists.',
        'Look for fewer multi-screen revisions after a design change.',
        r'representative screen|before (?:applying|rolling out).{0,40}(?:design|treatment)'),
}

def codex_projects(home):
    dbpath = home/'.codex/state_5.sqlite'
    if not dbpath.is_file():
        return {}
    db = sqlite3.connect(dbpath.as_uri()+'?mode=ro',uri=True,timeout=2)
    try:
        return dict(db.execute('select id,cwd from threads'))
    finally:
        db.close()

def project(value,home):
    if not value:
        return None
    path=Path(value)
    if not path.is_absolute() or path in (home,home/'Documents',Path('/')):
        return None
    for folder in (path,*path.parents):
        marker=folder/'.git'
        if marker.is_dir():
            return str(folder.resolve())
        if marker.is_file():
            try:
                ref=marker.read_text().strip().removeprefix('gitdir: ')
                common=(folder/ref/'commondir')
                if common.is_file():
                    return str((common.parent/common.read_text().strip()).resolve().parent)
            except OSError:
                return None
    return None

def entries(home, cutoff, warnings):
    try:
        projects = codex_projects(home)
    except sqlite3.Error:
        projects = {}
        warnings['Codex metadata unavailable'] += 1
    roots = {}
    def root(path):
        if path not in roots:
            roots[path] = project(path,home)
        return roots[path]
    for app, sid, text, stamp, scale in [('Claude','sessionId','display','timestamp',1000),
                                          ('Codex','session_id','text','ts',1)]:
        path = home/('.'+app.lower())/'history.jsonl'
        try:
            with path.open('rb') as f:
                for line in f:
                    try:
                        row = json.loads(line)
                        if float(row[stamp])/scale >= cutoff:
                            yield app, row[sid], row[text], float(row[stamp])/scale, root(row.get("project") or projects.get(row[sid]))
                    except (KeyError, ValueError, TypeError):
                        warnings[app+' skipped entries'] += 1
        except OSError:
            warnings[app+' history unavailable'] += 1
    for path in (home/'.cursor/projects').glob('*/agent-transcripts/*/*.jsonl'):
        try:
            if path.stat().st_mtime < cutoff:
                continue
            matches = [v for v in set(roots.values()) if v and v.lstrip('/').replace('/','-')==path.parents[2].name]
            with path.open('rb') as f:
                for line in f:
                    try:
                        row = json.loads(line)
                        if row.get('role') == 'user':
                            for part in row['message']['content']:
                                if part.get('type') == 'text':
                                    s = re.sub(r'<timestamp>.*?</timestamp>', '', part['text'], flags=re.S)
                                    yield 'Cursor',path.stem,s.replace('<user_query>','').replace('</user_query>',''),path.stat().st_mtime, matches[0] if len(matches)==1 else None
                    except (KeyError, ValueError, TypeError, AttributeError):
                        warnings['Cursor skipped entries'] += 1
        except OSError:
            warnings['Cursor unreadable files'] += 1
    path = home/'.local/share/devin/cli/sessions.db'
    if path.is_file():
        try:
            db = sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=2)
            try:
                for sid,raw,ts,cwd in db.execute('SELECT session_id,chat_message,message_nodes.created_at,working_directory FROM message_nodes JOIN sessions ON sessions.id=session_id WHERE message_nodes.created_at >= ?', (cutoff,)):
                    row = json.loads(raw)
                    if row.get('role') == 'user':
                        yield 'Devin',sid,row.get('content'),ts,root(cwd)
            finally:
                db.close()
        except (sqlite3.Error,ValueError,AttributeError):
            warnings['Devin incomplete'] += 1

DAY=86400

def candidates(rows,now):
    history=defaultdict(list)
    for app,sid,text,ts,repo in rows:
        if not repo or not isinstance(text,str) or not sid or not now-30*DAY<=ts<=now:
            continue
        s=re.sub(r'\s+',' ',text.lower()).strip()
        if not s or len(s)>350 or s.startswith(('<','!','{','output a summary','output a new summary')):
            continue
        history[(repo,sid)].append((ts,s))
    results=[]
    for key,rule in RULES.items():
        hits=[]
        for (repo,sid),turns in history.items():
            turns.sort(key=lambda x:x[0])
            for i,(ts,text) in enumerate(turns):
                if not re.search(rule.followup,text):
                    continue
                prior=[t for when,t in turns[max(0,i-5):i] if ts-when<=6*3600 and re.search(rule.context,t)]
                if prior:
                    hits.append((ts,repo,sid,prior[-1],text))
        # A copied transcript or repeated request must not inflate support.
        seen=set()
        sessions=set()
        evidence=[]
        for ts,repo,sid,before,after in sorted(hits,reverse=True):
            pair=re.sub(r'\W+',' ',before+' '+after)
            if sid in sessions or pair in seen:
                continue
            seen.add(pair)
            sessions.add(sid)
            evidence.append((ts,repo))
        projects=len({p for _,p in evidence})
        days=len({datetime.fromtimestamp(t).date() for t,_ in evidence})
        if projects>=2 and days>=3 and len(sessions)>=4 and evidence[0][0]>=now-14*DAY:
            results.append(dict(id=key,sessions=len(sessions),projects=projects,days=days,latest=evidence[0][0]))
    return sorted(results,key=lambda x:(-x['projects'],-x['sessions'],-x['days'],x['id']))

def atomic(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile('w',dir=path.parent,delete=False) as f:
        f.write(data)
        os.fchmod(f.fileno(),mode)
    os.replace(f.name,path)

def target(home,key):
    skill,title,_,_,evidence,rule,benefit,covered = RULES[key]
    path = home/'.agents/skills'/skill/'SKILL.md'
    if path.is_symlink() or path.parent.is_symlink() or not path.is_file():
        return None
    original = path.read_bytes()
    if re.search(covered,original.decode(),re.I) or rule.encode() in original:
        return None
    token = hashlib.sha256(original+key.encode()+rule.encode()).hexdigest()
    return path,dict(skill=skill,title=title,evidence=evidence,benefit=benefit,rule=rule,token=token)

def run(home, action, args, now, rows=None):
    folder = home/'.agents/workflow-review'
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (folder/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        file = folder/'inbox.json'
        state = json.loads(file.read_text()) if file.exists() else {'decisions':{}}
        if action=='daily':
            if state.get('version')==2 and datetime.fromtimestamp(now).date()==datetime.fromtimestamp(state.get('scanned',0)).date():
                return {}
            action='scan'
        if action=='scan':
            warnings=Counter()
            ranked=candidates(rows if rows is not None else entries(home,now-30*DAY,warnings),now)
            state=dict(version=2,scanned=now,partial=bool(warnings),decisions=state['decisions'],hits=ranked)
        elif action not in ('read','approve','dismiss'):
            raise ValueError('bad action')

        def items():
            for hit in state.get('hits',[]):
                key=hit['id']
                if key not in RULES or key in state['decisions'] or now-hit['latest']>14*DAY:
                    continue
                dest=target(home,key)
                if dest:
                    yield {**hit,**dest[1]}

        if action in ('approve','dismiss'):
            item=next((x for x in items() if args==[x['id'],x['token']]),None)
            if not item:
                raise ValueError('stale decision')
            key=item['id']
            if action=='approve':
                path,meta=target(home,key)
                if meta['token']!=item['token']:
                    raise ValueError('stale skill')
                old=path.read_bytes()
                atomic(folder/(key+'.before'),old.decode())
                if target(home,key)!=(path,meta):
                    raise ValueError('changed during approval')
                atomic(path,old.decode()+'\n\n## Workflow preference\n\n'+meta['rule']+'\n',path.stat().st_mode & 0o777)
            state['decisions'][key]=action
        proposals=list(items())
        if action!='read':
            atomic(file,json.dumps(state))
            lines=['# Workflow inbox','',datetime.fromtimestamp(state['scanned']).astimezone().isoformat(timespec='minutes'),'']
            if state['partial']:
                lines.append('Some local history was unavailable or skipped.')
            for item in proposals:
                lines.extend(['## '+item['title'],item['evidence'],
                    f"{item['projects']} projects · {item['sessions']} sessions · {item['days']} days in the last month.",
                    '',f"Proposed addition to /{item['skill']}",item['rule'],'',item['benefit'],''])
            lines.append('Review in Agent Deck → Workflow inbox.' if proposals else 'Nothing waiting for review.')
            atomic(folder/'latest.md','\n'.join(lines)+'\n')
        return dict(scanned=state.get('scanned'),partial=state.get('partial'),items=proposals,
                    pending=proposals[0] if proposals else None)

if __name__=='__main__':
    os.umask(0o077)
    result=run(Path.home(),sys.argv[1] if len(sys.argv)>1 else 'scan',sys.argv[2:],time.time())
    if len(sys.argv)>1 and sys.argv[1]!='daily':
        print(json.dumps(result))
