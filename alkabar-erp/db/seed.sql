-- DEMO DATA ONLY (fake). Never import real customer data from anyone else's system.
INSERT INTO entities (code, name, role, country) VALUES
 ('CUS-001','Tembo Traders Ltd','customer','Kenya'),
 ('CUS-002','Kivu Hardware Co.','customer','Uganda'),
 ('CAR-001','Demo Shipping Line','carrier','Kenya'),
 ('TRN-001','Demo Haulage Ltd','transporter','Kenya');

INSERT INTO job_files (ref,file_type,bl_no,customer_id,route,carrier,vessel,commodity,stage,eta)
SELECT 'AO-IM/2026/0001','IM','DEMO-BL-1001',id,'Mombasa → Kampala','Demo Shipping Line','MV DEMO ONE','Industrial machinery',4,'2026-12-09' FROM entities WHERE code='CUS-001';
INSERT INTO job_files (ref,file_type,bl_no,customer_id,route,commodity,stage,eta)
SELECT 'AO-IM/2026/0002','IM','DEMO-BL-1002',id,'Mombasa → Nairobi','General cargo',1,'2026-12-12' FROM entities WHERE code='CUS-001';
INSERT INTO job_files (ref,file_type,bl_no,customer_id,route,commodity,stage,eta)
SELECT 'AO-EX/2026/0001','EX','DEMO-BL-2001',id,'Kampala → Mombasa','Coffee (export)',5,'2026-12-07' FROM entities WHERE code='CUS-002';

INSERT INTO work_orders (file_id,wo_no,container_no,size_type,stage)
SELECT id,'WO-1-01','DEMO1234561','40HC',stage FROM job_files WHERE ref='AO-IM/2026/0001';
INSERT INTO work_orders (file_id,wo_no,container_no,size_type,stage)
SELECT id,'WO-1-02','DEMO1234572','40HC',stage FROM job_files WHERE ref='AO-IM/2026/0001';
INSERT INTO work_orders (file_id,wo_no,container_no,size_type,stage)
SELECT id,'WO-2-01','DEMO9876541','20GP',stage FROM job_files WHERE ref='AO-EX/2026/0001';

INSERT INTO tracking_events (file_id,stage,public_note,internal_note,visible_to_client)
SELECT id,2,'Customs cleared','Duty paid via agent; keep receipt',true FROM job_files WHERE ref='AO-IM/2026/0001';
INSERT INTO tracking_events (file_id,stage,public_note,internal_note,visible_to_client)
SELECT id,4,'Departed Mombasa','Driver delayed 2h',true FROM job_files WHERE ref='AO-IM/2026/0001';
INSERT INTO tracking_events (file_id,stage,public_note,internal_note,visible_to_client)
SELECT id,3,'INTERNAL: supplier dispute','do not show',false FROM job_files WHERE ref='AO-IM/2026/0001';

INSERT INTO trips (file_id,truck_plate,driver_name,driver_phone,status,last_location_text,progress_pct,last_ping_at)
SELECT id,'KXX 000A','Demo Driver','+254 700 000 000','on_road','Nakuru, Kenya',42,now() FROM job_files WHERE ref='AO-IM/2026/0001';

INSERT INTO documents (file_id,kind,filename,storage_key,visible_to_client)
SELECT id,'Bill of Lading','bl.pdf','demo/bl.pdf',true FROM job_files WHERE ref='AO-IM/2026/0001';
INSERT INTO documents (file_id,kind,filename,storage_key,visible_to_client)
SELECT id,'Internal costing sheet','costs.xlsx','demo/costs.xlsx',false FROM job_files WHERE ref='AO-IM/2026/0001';

INSERT INTO cost_lines (file_id,kind,account_type,account_name,rate)
SELECT id,'estimate','income','All in rate',1992 FROM job_files WHERE ref='AO-IM/2026/0001';
INSERT INTO cost_lines (file_id,kind,account_type,account_name,rate)
SELECT id,'estimate','expense','Port charges',1242 FROM job_files WHERE ref='AO-IM/2026/0001';

INSERT INTO invoices (number,file_id,customer_id,amount,due_date,status,issued_at)
SELECT 'INV-2026-0001',f.id,f.customer_id,1992,'2026-12-18','issued',now() FROM job_files f WHERE ref='AO-IM/2026/0001';
INSERT INTO invoices (number,customer_id,amount,due_date,status)
SELECT 'INV-DRAFT-0002',id,500,'2026-12-30','draft' FROM entities WHERE code='CUS-001';
INSERT INTO invoices (number,file_id,customer_id,amount,due_date,status,issued_at)
SELECT 'INV-2026-0002',f.id,f.customer_id,1150,'2026-12-20','issued',now() FROM job_files f WHERE ref='AO-EX/2026/0001';
