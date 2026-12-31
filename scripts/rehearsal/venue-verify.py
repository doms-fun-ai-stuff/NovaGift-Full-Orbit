#!/usr/bin/env python3
"""Verify sanitized local simulation evidence. Python 3.9+, stdlib, offline."""
from pathlib import Path
import sys
import hashlib
import math
import json
import statistics

if not __debug__:
    raise RuntimeError('Run Python without -O, assertions are required')
root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parent
def load(path):
    return json.loads(path.read_text(encoding='utf-8'))

def verify_run(folder):
    r = load(folder / 'result.json')
    expected = load(folder / 'expected.json')
    rows = load(folder / 'timings.json')
    resources = load(folder / 'resources.json')
    assert len(expected) == len(rows) == r['guests']
    assert len({e['walletDigest'] for e in expected}) == len(rows)
    assert len(resources) == r['monitor']['samples'] and resources
    assert r['ordinaryLimit'] == 100 and r['networkAddresses'] == 1 and r['delay'] == 5000
    acct = r['ledger']['accountStroops']
    assert r['ledger']['ok'] and r['ledger']['balanced']
    assert int(acct['funded']) == len(rows) * 30000000
    assert int(acct['difference']) == int(acct['unrecordedIn']) == int(acct['inFlightOut']) == 0
    assert int(acct['floatIn']) + int(acct['funded']) - int(acct['paid']) - int(acct['fees']) == int(acct['balance']) == int(acct['expected'])
    hashes = set()
    confirmed = []
    for e, t in zip(expected, rows):
        assert e['guest'] == t['guest'] and e['project'] == t['project']
        assert t['posts'] <= 1 and e['amountStroops'] == 30000000
        if not t['accepted']:
            assert not t['jobs'] and not t['confirmed'] and t['stop'] in ('claim', 'open', 'refresh')
            continue
        assert t['matched'] and t['confirmed'] and t['jobs'] == 1 and t['posts'] == 1
        assert t['hashDigest'] and t['hashDigest'] not in hashes
        assert t['actualDigest'] == e['walletDigest'] and int(t['amountStroops']) == e['amountStroops']
        assert t['settledMs'] >= t['acceptedMs'] and t['observedMs'] >= t['settledMs']
        assert t['queueAndSettlementMs'] == t['settledMs'] - t['acceptedMs']
        assert t['afterSettlementMs'] == t['observedMs'] - t['settledMs']
        assert t['simulatedVisibleMs'] == t['observedMs'] - t['acceptedMs']
        assert t['postResponseMs'] <= t['acceptedMs'] - t['postMs']
        hashes.add(t['hashDigest'])
        confirmed.append(t)
    assert len(confirmed) == r['paid'] == r['receipts'] == r['accepted'] == r['uniqueHashes']
    assert int(acct['paid']) == len(confirmed) * 30000000 and int(acct['fees']) == len(confirmed) * 100
    assert all(r[k] == 0 for k in ('failedJobs','duplicatePayments','lostAccepted','unmatched','repeatedPosts','early'))
    for metric, summary in r['times'].items():
        a = sorted(t[metric] for t in confirmed)
        assert summary == dict(n=len(a), min=a[0], median=statistics.median(a), p95=a[math.ceil(.95*len(a))-1], max=a[-1])
    assert r['clean']
    for index,p in enumerate(r['projects']):
        if p['http'] != 200:
            assert p['http'] == 401 and not r['complete']
            continue
        assert int(p['funded']) == sum(e['amountStroops'] for e in expected if e['project'] == index)
        assert int(p['paid']) == sum(int(t['amountStroops']) for t in confirmed if t['project'] == index)
        assert int(p['funded']) == int(p['available']) + int(p['paid']) + int(p['reserved'])
    print(r['offset'], r['profile'], len(hashes), '/', len(rows), 'paid and matched, p95',
          r['times']['postResponseMs']['p95'], 'ms, all requests succeeded:', r['complete'])
    return r

if (root/'result.json').is_file():
    verify_run(root)
else:
    manifest = root/'SHA256SUMS'
    if manifest.exists():
        for line in manifest.read_text(encoding='utf-8').splitlines():
            value, name = line.split('  ', 1)
            path = (root/name).resolve()
            assert root in path.parents
            assert hashlib.sha256(path.read_bytes()).hexdigest() == value, name
    files = sorted(root.glob('run-*/result.json'))
    assert files
    runs = [verify_run(p.parent) for p in files]
    if manifest.exists():
        final = [r for r in runs if r['offset'] in range(3611,3662,10)]
        assert len(final) == 6 and sum(r['profile']=='burst' for r in final)==3
        assert all(r['complete'] and r['paid']==200 for r in final)
        for offset in (8151,8153):
            f = load(root/f'run-{offset}/failures.json')
            assert f['offset']==offset and f['uniqueConfirmed']==len(f['rows'])==30
            assert set(t['guest'] for t in f['rows'])==set(range(1,31))
            assert len({t['hashDigest'] for t in f['rows'] if t['hashDigest']}) == 30
            assert all(int(t['amountStroops'])==30000000 for t in f['rows'])
            assert all(sum(t['project']==k for t in f['rows'])==15 for k in (1,2))
            assert f['failedAttemptsOnLedger']==1 and f['ledger']['ok'] and f['ledger']['balanced']
            assert f['ledger']['checks']=={'PASS':43}
            amounts = f['ledger']['accountStroops']
            assert int(amounts['paid'])==int(amounts['funded'])==900000000
            assert int(amounts['difference'])==int(amounts['unrecordedIn'])==int(amounts['inFlightOut'])==0
            assert int(amounts['floatIn'])-int(amounts['fees'])==int(amounts['balance'])==int(amounts['expected'])
            assert int(amounts['fees'])==3100
            # Pilot 8151 predates the explicit counters. Verify the actual rows,
            # hashes and balanced ledger above without rewriting the pilot.
            if offset == 8153 or 'duplicatePayments' in f:
                assert f['usedTickets']==30 and f['unmatchedCommitments']==f['duplicatePayments']==0
        for offset in (4160,4491):
            browser = load(root/f'run-{offset}/browser.json')
            assert browser['stage']=='passed' and browser['external']==0 and browser['ledger']['ok']
            assert browser['runs'][0]['realExpiryMs']>=300000
            assert all(abs(r['shown']-r['expected'])<=2 for r in browser['runs'][0]['seconds'])
            assert all(g['claims']==(2 if g['mode']=='countdown' else 1) for g in browser['runs'])
        for offset in (4300,4303):
            # The audit is the one file of the run that holds all three, whatever it is called.
            audit, = [r for r in map(load, (root/f'run-{offset}').glob('*.json')) if isinstance(r, dict) and {'stage','checks','audit'} <= r.keys()]
            assert audit['stage']=='complete' and audit['checks'] and all(audit['checks'].values())
            assert audit['audit']['ok'] and audit['audit']['balanced'] and int(audit['audit']['difference'])==0
        single = next(r for r in runs if r['offset']==3781)
        assert single['complete'] and single['paid']==200
        print('Single-project claim p95',single['times']['postResponseMs']['p95'],'ms. Target <1000 ms.')
    print('Verified', len(runs), 'cohorts. A clean ledger can coexist with a refused request or an expired dashboard session.')
