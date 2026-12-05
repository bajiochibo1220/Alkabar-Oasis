import json, re
from playwright.sync_api import sync_playwright
site=open('public/site/index.html').read(); erp=open('public/erp/index.html').read()
SET={k:'x' for k in 'brand_name brand_tagline hero_eyebrow hero_title hero_text vision_heading vision_text mission_heading mission_text footer_text'.split()}
SET.update(brand_name='Alkabar Oasis',color_navy='#0a1048',color_orange='#f26a1b',contact_whatsapp='254700000000',hero_title='Hero from DB')
STG=[{'code':i,'name':n} for i,n in enumerate(['File opened','Documents received','Customs cleared','Gate out port','In transit','Border crossing','Delivered'])]
FILE={'id':'11111111-1111-1111-1111-111111111111','ref':'AO-IM/2026/0001','customer':'Demo','route':'Mombasa to Kampala','bl_no':'B1','stage':4,'eta':'2026-12-09','status':'active','stage_name':'In transit','commodity':'Machinery',
 'containers':[{'wo_no':'WO-1','container_no':'DEMO1','size_type':'40HC'}],'events':[{'stage':'In transit','public_note':'Departed','occurred_at':'2026-12-04T06:00:00Z','visible_to_client':True,'stage_n':4}],
 'trips':[{'id':'t1','truck_plate':'KXX 1','driver_name':'D','driver_phone':'1','status':'on_road','last_location_text':'Nakuru','progress_pct':42}],'documents':[],'cost_lines':[],'invoices':[]}
def handler(route):
    u=route.request.url; p=u.split('/api',1)[1].split('?')[0]; m=route.request.method
    def j(d,s=200): route.fulfill(status=s,content_type='application/json',body=json.dumps(d))
    if p=='/public/site': return j({'settings':SET,'services':[{'id':'s1','title':'Customs Clearance','summary':'S'}],'stages':STG})
    if p=='/portal/refresh': return j({'error':'no'},401)
    if p=='/portal/login': return j({'token':'tok'})
    if p=='/portal/me': return j({'name':'A','email':'a@x.com','company':'Tembo'})
    if p=='/portal/files': return j([{'id':FILE['id'],'ref':FILE['ref'],'route':FILE['route'],'commodity':'M','stage':4,'stage_name':'In transit'}])
    if p.startswith('/portal/files/'): return j(FILE)
    if p=='/portal/invoices': return j([])
    if p=='/public/track': return j({'ref':'AO-IM/2026/0001','route':'R','stage':'In transit','eta':None})
    if p=='/public/leads': return j({'ok':True},201)
    if p=='/staff/login': return j({'token':'st','name':'Edwin','role':'admin'})
    if p=='/staff/dashboard': return j({'active_files':2,'containers':3,'trucks':1,'pending_users':1,'new_leads':0,'unpaid':10})
    if p=='/staff/files' and m=='GET': return j([{'id':FILE['id'],'ref':FILE['ref'],'customer':'Demo','route':'R','stage_name':'In transit','eta':None}])
    if p.startswith('/staff/files/') and m=='GET': return j(FILE)
    if p=='/staff/entities': return j([{'id':'e1','code':'CUS-1','name':'Demo','country':'KE'}])
    if p=='/staff/portal-users': return j([{'id':'u1','name':'N','email':'n@x.com','phone':'1','company_requested':'C','email_verified_at':'2026-12-01'}])
    if p=='/staff/leads': return j([])
    if p=='/staff/site': return j({'settings':SET,'services':[{'id':'s1','title':'T','summary':'S','sort':1,'active':True}]})
    return j({'ok':True})
errs=[]
with sync_playwright() as pw:
    b=pw.chromium.launch();
    for name,vp in (('desktop',{'width':1280,'height':800}),('mobile',{'width':390,'height':800})):
        pg=b.new_page(viewport=vp); pg.on('pageerror',lambda e:errs.append(('pageerror',name,str(e)))); pg.on('console',lambda m:m.type=='error' and errs.append(('console',name,m.text)))
        pg.route('**/api/**',handler)
        pg.route('http://t/site',lambda r:r.fulfill(content_type='text/html',body=site)); pg.route('http://t/erp',lambda r:r.fulfill(content_type='text/html',body=erp))
        pg.goto('http://t/site'); pg.wait_for_timeout(400)
        t=pg.inner_text('body'); assert 'Hero from DB' in t,'site hero not from API'
        for h in ('about','track','login'): pg.evaluate(f"location.hash='{h}'"); pg.wait_for_timeout(200)
        pg.fill('#l_e','a@x.com'); pg.fill('#l_p','pw'); pg.click('[data-a=login]'); pg.wait_for_timeout(500)
        assert 'My Shipments' in pg.inner_text('body'),'portal not shown'
        pg.click('[data-a=open]'); pg.wait_for_timeout(300); assert 'Nakuru' in pg.inner_text('body'),'portal detail'
        pg.screenshot(path=f'/tmp/site_{name}.png')
        pg.goto('http://t/erp'); pg.wait_for_timeout(300); pg.fill('#le','e@x.com'); pg.fill('#lp','pw'); pg.click('#login button'); pg.wait_for_timeout(500)
        assert 'Active files' in pg.inner_text('body'),'erp dashboard'
        for h in ('files','file-11111111-1111-1111-1111-111111111111','entities','approvals','leads','site'): pg.evaluate(f"location.hash='{h}'"); pg.wait_for_timeout(300)
        pg.screenshot(path=f'/tmp/erp_{name}.png')
    b.close()
print('ERRORS:',errs or 'none')
