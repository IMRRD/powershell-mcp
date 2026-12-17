import datetime as dt
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('weekly_digest', Path(__file__).with_name('weekly_digest.py'))
w = importlib.util.module_from_spec(spec); spec.loader.exec_module(w)
from test_weekly_digest import fixture, trend_fixture, START, END, NOW, Conn, result_rows

class ChartReview(unittest.TestCase):
    def test_separate_stream_bars_and_outcomes(self):
        f = fixture()
        plain, markup = w.review_report(f, START, END, NOW)
        self.assertIn('13', plain)
        self.assertIn('Tool usage |', plain)
        self.assertIn('Recorded outcomes |', plain)
        self.assertNotIn('Legacy calls', plain)
        self.assertIn('cid:review-usage', markup)
        self.assertIn('cid:review-outcomes', markup)
        self.assertNotIn('display:inline-block', markup)
        self.assertEqual(markup.count('<table role="presentation"'),2)
        self.assertNotIn('<th', markup)
        self.assertEqual(markup.count('<b>Takeaway</b>'),1)
        self.assertEqual(markup.count('<b>Action</b>'),1)
        self.assertLess(len(plain), 1900)
        self.assertLessEqual(plain.count('Action:'), 3)

    def test_narrative_is_evidence_bound_and_keeps_missing_distinct(self):
        f=fixture()
        f['tools']=[('unknown_origin','metrics','run_powershell',40),
                    ('unknown_origin','metrics','execution_status',30),
                    ('unknown_origin','metrics','ssh_exec',25)]
        f['axes']=[('unknown_origin','run_powershell','outcomes',b,n) for b,n in
                   [('success',20),('error',8),('timeout',12)]] + [
                   ('unknown_origin','execution_status','outcomes',b,n) for b,n in
                   [('success',15),('unknown',15)]] + [
                   ('unknown_origin','ssh_exec','durations','lt100',25)]
        cfg=dict(sender='fixture@example.invalid',recipient=w.RECIPIENT,approved_recipients=[w.RECIPIENT])
        cfg['private_small_counts']=cfg.copy()
        plain,markup=w.review_report(f,START,END,NOW,cfg)
        for body in (plain,markup):
            self.assertIn('run_powershell',body)
            self.assertIn('8/40',body)
            self.assertIn('12/40',body)
            self.assertIn('partial or missing',body)
            self.assertNotIn('Recorded errors warrant investigation',body)
            self.assertNotIn('Inspect the tool with the most recorded errors',body)
            self.assertNotIn('root cause',body)
        self.assertIn('unknown 15',plain)
        self.assertEqual(markup.count('<b>Takeaway</b>'),1)
        self.assertEqual(markup.count('<b>Action</b>'),1)
        public={k:v for k,v in cfg.items() if k!='private_small_counts'}
        for body in w.review_report(f,START,END,NOW,public):
            self.assertNotIn('8/40',body)
            self.assertNotIn('12/40',body)
        f['axes']=[('unknown_origin','run_powershell','outcomes','success',40)]
        plain,_=w.review_report(f,START,END,NOW,cfg)
        self.assertIn('no errors or timeouts appear in complete recorded outcome groups',plain)
        self.assertIn('partial or missing',plain)

    def test_narrative_withheld_many_tools_and_no_outcomes(self):
        f=fixture()
        tools=sorted(w.TOOLS)[:7]
        f['tools']=[('unknown_origin','metrics',tool,20) for tool in tools]
        f['axes']=[('unknown_origin',tool,'outcomes','success',20) for tool in tools]
        f['axes'][-1]=('unknown_origin',tools[-1],'outcomes','success',15)
        f['axes'].append(('unknown_origin',tools[-1],'outcomes','error',5))
        for body in w.review_report(f,START,END,NOW):
            self.assertNotIn('5/20',body)
            self.assertNotIn(tools[-1]+': 5',body)
        f=fixture();f['axes']=[]
        for body in w.review_report(f,START,END,NOW):
            self.assertIn('outcome evidence is unavailable',body)
            self.assertIn('partial or missing',body)
            self.assertNotIn('0% failure',body)

    def test_grouped_remainder_outcomes_never_become_no_errors(self):
        from email.message import EmailMessage
        from email.parser import BytesParser
        from email import policy
        f=fixture(); names=sorted(w.TOOLS)[:7]
        f['tools']=[('unknown_origin','metrics',tool,40) for tool in names]
        f['axes']=[('unknown_origin',tool,'outcomes','success',40) for tool in names[:5]]
        f['axes'] += [('unknown_origin',names[5],'outcomes','success',20),
                      ('unknown_origin',names[5],'outcomes','error',10),
                      ('unknown_origin',names[5],'outcomes','timeout',10),
                      ('unknown_origin',names[6],'outcomes','success',20),
                      ('unknown_origin',names[6],'outcomes','unknown',20)]
        def assert_mime(data,cfg):
            plain,markup=w.review_report(data,START,END,NOW,cfg)
            msg=EmailMessage();msg.set_content(plain);msg.add_alternative(markup,subtype='html')
            parts=list(BytesParser(policy=policy.default).parsebytes(msg.as_bytes()).iter_parts())
            for part in parts:
                body=part.get_content()
                self.assertIn('Other tools (grouped)',body)
                self.assertIn('20/80',body)
                self.assertNotIn('no errors or timeouts appear',body)
                self.assertIn('not recorded failures',body)
            self.assertIn('10/80',plain)
        assert_mime(f,None)
        # The same tool may occur in more than one origin; grouped counts are
        # a marginal, never an attribution to one origin or one invocation.
        f['tools'].remove(('unknown_origin','metrics',names[6],40))
        f['tools'] += [('unknown_origin','metrics',names[6],20),('internal','metrics',names[6],20)]
        f['axes'].remove(('unknown_origin',names[6],'outcomes','success',20))
        f['axes'].remove(('unknown_origin',names[6],'outcomes','unknown',20))
        f['axes'] += [('unknown_origin',names[6],'outcomes','success',20),('internal',names[6],'outcomes','unknown',20)]
        assert_mime(f,None)
        f['axes']=[row for row in f['axes'] if row[1]!=names[6]]
        plain,markup=w.review_report(f,START,END,NOW)
        self.assertIn('partial or missing',plain)
        self.assertIn('10/40',plain)
        self.assertNotIn('no errors or timeouts appear',plain+markup)

    def test_png_geometry_labels_and_percentages(self):
        import struct
        import zlib

        def pixels(png):
            self.assertEqual(png[:8], bytes((137,80,78,71,13,10,26,10)))
            offset=8; payload=bytearray(); width=height=None
            while offset<len(png):
                size=struct.unpack_from('!I',png,offset)[0]
                tag=png[offset+4:offset+8]
                chunk=png[offset+8:offset+8+size]
                crc=struct.unpack_from('!I',png,offset+8+size)[0]
                self.assertEqual(crc,zlib.crc32(tag+chunk)&0xffffffff)
                if tag==b'IHDR':
                    width,height,depth,color,comp,filter_method,interlace=struct.unpack('!IIBBBBB',chunk)
                    self.assertEqual((depth,color,comp,filter_method,interlace),(8,2,0,0,0))
                if tag==b'IDAT': payload.extend(chunk)
                offset+=size+12
            self.assertEqual(offset,len(png))
            raw=zlib.decompress(payload)
            self.assertEqual(len(raw),height*(1+width*3))
            def at(x,y):
                base=y*(1+width*3)
                self.assertEqual(raw[base],0)
                return tuple(raw[base+1+x*3:base+4+x*3])
            return width,at

        rows=[('alpha',{'calls':60}),('beta',{'calls':30})]
        width,at=pixels(w.review_png(rows))
        self.assertEqual(width,680)
        self.assertEqual(at(16,52),(39,91,159))
        self.assertEqual(at(16+324,52),(39,91,159))
        self.assertEqual(at(16+325,98),(229,234,240))
        self.assertTrue(any(at(x,y)!=(255,255,255) for x in range(16,80) for y in range(28,48)))
        outcome=w.review_png([('alpha',{'success':3,'error':1,'unknown':1}),
                              ('beta',{'success':2,'error':2,'unknown':1})],True)
        _,at=pixels(outcome)
        for y in (94,140):
            self.assertEqual(at(16+100,y),(32,120,78))
            self.assertEqual(at(16+580,y),(90,99,112))
        self.assertTrue(any(at(x,y)!=(255,255,255) for x in range(16,80) for y in range(18,38)))

    def test_missing_outcomes_not_zero_and_small_complements(self):
        f = fixture(); f['axes'] = [('unknown_origin','ssh_exec','durations','lt100',13)]
        for body in w.review_report(f, START, END, NOW):
            self.assertIn('unavailable', body)
            self.assertNotIn('0% failure', body)
        f = fixture(); f['adoption'] = [('unknown_origin', 30, 13, 13)]
        for body in w.review_report(f, START, END, NOW):
            self.assertIn('Not shown', body)
            self.assertNotIn('13', body)

    def test_complete_and_partial_groups_in_real_mime(self):
        from email.message import EmailMessage
        from email import policy
        from email.parser import BytesParser
        f=fixture()
        f['tools']=[('unknown_origin','metrics','ssh_exec',30),('unknown_origin','metrics','winrm_exec',30)]
        f['axes']=[('unknown_origin','ssh_exec','outcomes','success',30),
                   ('unknown_origin','winrm_exec','outcomes','success',25)]
        # The joint function permits partial outcome marginal. No prior-week
        # aggregate is queried or rendered for this one-shot review.
        f['version_outcomes']=[]
        cfg=dict(sender='fixture@example.invalid',recipient=w.RECIPIENT,approved_recipients=[w.RECIPIENT])
        cfg['private_small_counts']=cfg.copy()
        plain,markup=w.review_report(f,START,END,NOW,cfg)
        msg=EmailMessage();msg.set_content(plain);msg.add_alternative(markup,subtype='html')
        parts=list(BytesParser(policy=policy.default).parsebytes(msg.as_bytes()).iter_parts())
        self.assertEqual([p.get_content_type() for p in parts],['text/plain','text/html'])
        for body in (p.get_content() for p in parts):
            self.assertIn('unavailable',body)
            if body == plain:
                self.assertIn('Outcome coverage: 1/2',body)
                self.assertIn('winrm_exec (unknown_origin): recorded outcomes unavailable',body)
            if body == plain: self.assertIn('ssh_exec',body)
            self.assertNotIn('winrm_exec (unknown_origin) — success',body)
            self.assertNotIn(' → ',body)
        public={k:v for k,v in cfg.items() if k!='private_small_counts'}
        for body in w.review_report(f,START,END,NOW,public):
            self.assertNotIn('Outcome coverage: 1/2',body)
            self.assertNotIn('winrm_exec (unknown_origin): recorded outcomes unavailable',body)

    def test_current_only_query_never_fetches_prior_window(self):
        f=fixture()
        rows=[f['adoption'],f['events'],f['tools'],f['axes'],f['quality'],
              [(f['unknown_receipt_count'],)],f['receipts'],[(f['imported'],)],[],[],[],[(False,False)]]
        conn=Conn(rows)
        data=w.aggregates(conn,START,END,current_only=True)
        self.assertNotIn('previous',data)
        self.assertTrue(all(START-dt.timedelta(days=7) not in (params or ()) for params in conn.cur.params))
        self.assertIn('Tool usage',w.review_report(data,START,END,NOW)[0])

    def test_safe_prior_comparison_still_never_published(self):
        f=trend_fixture()
        for body in w.review_report(f,START,END,NOW):
            self.assertNotIn('Comparable prior week',body)
            self.assertNotIn(' → ',body)
            self.assertNotIn('previous',body.lower())

    def test_many_categories_no_top_n_remainder(self):
        f = fixture()
        tools = sorted(w.TOOLS)[:7]
        f['tools'] = [('unknown_origin','metrics',tool,20) for tool in tools]
        f['axes'] = [('unknown_origin',tool,'outcomes','success',20) for tool in tools]
        plain, markup = w.review_report(f,START,END,NOW)
        self.assertEqual(plain.count('Tool usage |'),1)
        self.assertEqual(plain.count('Recorded outcomes |'),1)
        self.assertIn('Other tools',plain)
        self.assertIn('cid:review-usage',markup)
        self.assertNotIn('<p>1.',markup)
        self.assertIn('Tool usage | recorded metric calls',plain)
        self.assertIn('Recorded outcomes |',plain)
        self.assertNotIn('140',plain)

    def test_incompatible_comparison_and_private_guard(self):
        f = trend_fixture()
        f['previous']['axes'][0] = ('unknown_origin','ssh_exec','outcomes','success',179)
        f['previous']['axes'][1] = ('unknown_origin','ssh_exec','outcomes','error',1)
        for body in w.review_report(f, START, END, NOW):
            self.assertIn('Tool usage', body)
            self.assertIn('Recorded outcomes', body)
            self.assertNotIn('Comparable prior week', body)
            self.assertNotIn('400 →', body)
        f = fixture(); f['adoption'] = [('unknown_origin',12,12,0)]
        with self.assertRaisesRegex(ValueError,'audience'):
            w.review_report(f, START, END, NOW, {'private_small_counts': {'recipient':'other@example.invalid'}})

if __name__ == '__main__': unittest.main()
