import importlib.util, pathlib, tempfile, zipfile, unittest, json, os, time, shutil, subprocess, sys, urllib.request, urllib.error, re
from unittest.mock import patch
P=pathlib.Path(__file__).with_name('projectivy_icon_studio_v02.py')
spec=importlib.util.spec_from_file_location('studio',P); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
class FakeADB(m.ADB):
    def __init__(self,fail=False): super().__init__('fake'); self.fail=fail; self.calls=[]
    def files(self): return []
    def import_file(self,p):
        self.calls.append(m.sha(p))
        if self.fail: raise ValueError('simulated ADB loss')
        return {'status':'confirmation_required_not_verified'}
class Test(unittest.TestCase):
    def setUp(self):
        self.t=tempfile.TemporaryDirectory(); self.r=pathlib.Path(self.t.name); self.exports=self.r/'exports'; self.exports.mkdir(); self.h=self.r/'home'; self.s=self.r/'shared'; self.a=FakeADB(); self.st=m.Studio(self.h,self.s,[self.exports],self.a); self.orig=self.exports/'original.plbackup'; self.orig.write_bytes(b'original config'); self.src=self.st.scan()[0]; self.oid=next(iter(self.src)); self.st.capture(self.oid,True)
    def tearDown(self): self.t.cleanup()
    def pack(self):
        z=self.r/'pack.zip'
        with zipfile.ZipFile(z,'w') as f:
            f.writestr('icons/com.example.tv.gif',b'GIF89a1234'); f.writestr('next.plbackup',b'new configuration')
        return m.stage_zip(z,self.s)['id']
    def fresh(self):
        self.st.begin(); p=self.exports/'fresh.plbackup'; p.write_bytes(b'current config'); k=next(k for k,v in self.st.scan()[0].items() if v['path']==str(p)); return self.st.capture(k,fresh=True)['backup']
    def test_original_no_overwrite(self):
        with self.assertRaises(ValueError): self.st.capture(self.oid,True)
        self.assertEqual(m.verify_backup(self.h,'original').read_bytes(),b'original config')
    def test_stale(self):
        self.st.begin()
        with self.assertRaises(ValueError): self.st.capture(self.oid,fresh=True)
    def test_no_backup_no_apply(self):
        with self.assertRaises(ValueError): self.st.prepare(self.pack(),'next.plbackup','manual')
    def test_manual_apply_and_restore(self):
        key=self.pack(); b=self.fresh(); tx=self.st.prepare(key,'next.plbackup','manual'); self.assertEqual(tx['before'],b); self.assertTrue(pathlib.Path(tx['import']['file']).exists()); self.st.confirm('failed'); st=m.Studio(self.h,self.s,[self.exports],self.a); self.assertEqual(st.pending()['status'],'user_reported_failure'); r=st.restore(b,'manual'); self.assertEqual(pathlib.Path(r['manual_file']).read_bytes(),b'current config'); st.confirm('restored'); self.assertIsNone(st.pending())
    def test_adb_loss(self):
        k=self.pack(); b=self.fresh(); self.a.fail=True
        with self.assertRaises(ValueError): self.st.prepare(k,'next.plbackup','adb')
        self.assertEqual(self.st.pending()['before'],b); self.assertEqual(self.st.pending()['status'],'import_failed_or_unknown'); self.a.fail=False; self.st.restore(b,'adb'); self.st.confirm('restored'); self.assertIsNone(self.st.pending())
    def test_adb_not_success_until_confirm(self):
        k=self.pack(); self.fresh(); self.st.prepare(k,'next.plbackup','adb'); self.assertTrue(self.st.pending()); self.st.confirm('accepted'); self.assertIsNone(self.st.pending())
    def test_corrupt_original(self):
        p=m.verify_backup(self.h,'original'); p.chmod(0o600); p.write_bytes(b'bad'); self.assertEqual(self.st.audit_all()[0]['integrity'],'FAIL'); self.fresh()
        with self.assertRaises(ValueError): self.st.prepare(self.pack(),'next.plbackup','manual')
    def test_corrupt_assets(self):
        k=self.pack(); (self.s/k/'icons/com.example.tv.gif').write_bytes(b'corrupt'); self.fresh()
        with self.assertRaises(ValueError): self.st.prepare(k,'next.plbackup','manual')
    def test_recover_pack(self):
        k=self.pack(); self.st.archive_pack(k)
        with self.assertRaises(ValueError): self.st.recover_pack(k)
        shutil.rmtree(self.s/k); self.st.recover_pack(k); self.assertEqual((self.s/k/'icons/com.example.tv.gif').read_bytes(),b'GIF89a1234')
    def test_archive_corruption(self):
        k=self.pack(); self.st.archive_pack(k); (self.h/'packs'/k/'icons/com.example.tv.gif').write_bytes(b'bad'); self.assertEqual(self.st.status()['archives'][0]['integrity'],'FAIL')
    def test_zip_traversal(self):
        p=self.r/'bad.zip'
        with zipfile.ZipFile(p,'w') as z:z.writestr('../bad.gif',b'x')
        with self.assertRaises(ValueError):m.stage_zip(p,self.s)
    def test_format_audit(self):
        p=self.r/'x.plbackup'; p.write_bytes(b'PK\x03\x04invalid')
        with self.assertRaises(zipfile.BadZipFile):m.format_audit(p)
    def test_manual_session(self):
        k=self.pack(); b=self.fresh(); tx=self.st.manual_session(k); self.assertEqual(tx['before'],b); self.assertTrue((self.h/'packs'/k).exists()); self.st.confirm('failed'); self.st.restore(b,'manual'); self.st.confirm('restored'); self.assertIsNone(self.st.pending())
    def test_rehearsal(self):
        b=self.fresh(); self.st.rehearse('manual'); self.assertEqual(self.st.pending()['before'],b); self.st.confirm('restored'); self.assertIsNone(self.st.pending())
    def test_remote_pull_hash(self):
        a=m.ADB('serial'); e={'path':'/sdcard/Download/x.plbackup','size':3}; p=self.r/'pull.plbackup'; p.write_bytes(b'bad')
        with patch.object(a,'shell',return_value='0'*64+'  x'),patch.object(a,'run',return_value=''):
            with self.assertRaises(ValueError): a.pull(e,p)
    def test_adb_command(self):
        a=m.ADB('serial'); p=self.orig
        with patch.object(a,'probe',return_value={}), patch.object(a,'shell',side_effect=['',m.sha(p)+'  file','Status: ok\nActivity: '+m.IMPORT]) as sh, patch.object(a,'run',return_value='') as run:
            result=a.import_file(p); self.assertIn(m.REMOTE_DIR,result['remote_file']); self.assertNotIn('unattended',result['remote_file']); self.assertIn(m.IMPORT,sh.call_args.args)
    def test_http(self):
        import socket
        with socket.socket() as sock: sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
        proc=subprocess.Popen([sys.executable,str(P),'--home',str(self.h),'--shared',str(self.s),'serve','--port',str(port),'--export-dir',str(self.exports)],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            proc.stdout.readline(); token=proc.stdout.readline().split(': ',1)[1].strip(); base=f'http://127.0.0.1:{port}'
            self.assertIn(b'Icon Studio 0.2',urllib.request.urlopen(base).read())
            def req(op,t=token): return urllib.request.urlopen(urllib.request.Request(base+'/api/'+op,data=b'{}',headers={'Content-Type':'application/json','X-Studio-Token':t}))
            with self.assertRaises(urllib.error.HTTPError) as e: req('status','bad')
            self.assertEqual(e.exception.code,403); self.assertEqual(json.load(req('status'))['backups'][0]['integrity'],'pass'); self.assertIn('session',json.load(req('begin')))
        finally:
            proc.terminate(); proc.communicate(timeout=5)
if __name__=='__main__': unittest.main(verbosity=2)
