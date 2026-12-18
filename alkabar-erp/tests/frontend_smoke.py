import json
import os
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

SITE = open("public/site/index.html", encoding="utf-8").read()
PORTAL = open("public/portal/index.html", encoding="utf-8").read()
ERP = open("public/erp/index.html", encoding="utf-8").read()
SERVICE_ID = "11111111-1111-1111-1111-111111111111"
SETTINGS = {
    "brand_name": "Alkabar Oasis",
    "brand_tagline": "Investment & Logistics",
    "logo": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmHUAAAAASUVORK5CYII=",
    "color_navy": "#0a1048",
    "color_orange": "#f26a1b",
    "hero_eyebrow": "Connecting Opportunities. Delivering Excellence.",
    "hero_1_text": "Connecting Opportunities. Delivering Excellence. Building Tomorrow.",
    "hero_title": "Welcome to AlKabar Oasis Investment & Logistics Company",
    "hero_text": "Welcome to AlKabar Oasis Investment & Logistics Company. Connecting Opportunities. Delivering Excellence. Building Tomorrow. At AlKabar Oasis Investment & Logistics Company, we are committed to creating value through innovative investment solutions and reliable logistics services. We strive to bridge opportunities, connect markets and provide efficient business solutions that support growth, progress and lasting partnerships. With a strong focus on professionalism, integrity and customer satisfaction, we aim to deliver excellence in every endeavour.",
    "vision_heading": "Vision from the database",
    "vision_text": "Vision copy from the database",
    "mission_heading": "Mission from the database",
    "mission_text": "Mission copy from the database",
    "footer_text": "Footer",
    "contact_phone": "+254 700 000 000",
    "contact_email": "info@example.com",
    "contact_address": "Mombasa, Kenya",
    "contact_whatsapp": "254700000000",
    "social_facebook": "https://facebook.com/alkabar",
    "social_linkedin": "https://linkedin.com/company/alkabar",
}
SERVICES = [
    {
        "id": SERVICE_ID,
        "title": "Customs Clearance",
        "summary": "Service card summary",
        "details": "Service detail text from the ERP",
        "sort": 1,
        "active": True,
    }
]
FILE = {
    "id": SERVICE_ID,
    "ref": "AO-IM/2026/0001",
    "customer": "Demo",
    "route": "Mombasa to Kampala",
    "bl_no": "B1",
    "file_type": "TRANSPORT",
    "stage": 4,
    "eta": "2026-12-09",
    "status": "active",
    "stage_name": "In transit",
    "commodity": "Machinery",
    "containers": [{"wo_no": "WO-1", "container_no": "DEMO1", "size_type": "40HC"}],
    "events": [{"stage": "In transit", "public_note": "Departed", "occurred_at": "2026-12-04T06:00:00Z", "visible_to_client": True, "stage_n": 4}],
    "trips": [{"id": "t1", "truck_plate": "KXX 1", "trailer_plate": "TR 1", "transporter_id": "e2", "transporter_name": "Demo Transporter", "transporter_contact_name": "Sam", "transporter_phone": "+254700000000", "transporter_email": "transport@example.com", "driver_name": "D", "driver_phone": "1", "status": "on_road", "last_location_text": "Nakuru", "progress_pct": 42}],
    "documents": [],
    "cost_lines": [],
    "invoices": [],
}

verify_calls = []
mfa_calls = []
staff_mfa_resend_calls = []
profile_calls = []
password_change_calls = []
new_file_calls = []
resend_calls = []
registration_calls = []
site_saves = []
service_saves = []
document_upload_signatures = []
uploaded_documents = []
operations_document_registrations = []


def api(route):
    path = route.request.url.split("/api", 1)[1].split("?", 1)[0]

    def json_response(data, status=200):
        route.fulfill(status=status, content_type="application/json", body=json.dumps(data))

    if path == "/public/site":
        return json_response({"settings": SETTINGS, "services": SERVICES, "stages": []})
    if path == "/portal/refresh":
        return json_response({"error": "No session"}, 401)
    if path == "/portal/verify":
        verify_calls.append(route.request.post_data_json)
        return json_response({"ok": True})
    if path == "/portal/resend-verification":
        resend_calls.append(route.request.post_data_json)
        return json_response({"ok": True})
    if path == "/portal/register":
        registration_calls.append(route.request.post_data_json)
        return json_response({"ok": True, "message": "Check your email."}, 202)
    if path == "/portal/login":
        return json_response({"token": "portal-token"})
    if path == "/portal/me":
        return json_response({"name": "Client", "email": "client@example.com", "company": "Example Ltd"})
    if path == "/portal/files":
        return json_response([])
    if path == "/portal/invoices":
        return json_response([])
    if path == "/public/track":
        return json_response({"ref": "AO-IM/2026/0001", "route": "R", "stage": "In transit", "eta": None})
    if path == "/public/leads":
        return json_response({"ok": True}, 201)
    if path == "/staff/login":
        return json_response({"mfa_required": True, "challenge_id": "22222222-2222-4222-8222-222222222222", "masked_email": "st***@example.com", "resend_at": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat()})
    if path == "/staff/resend-login-code":
        staff_mfa_resend_calls.append(route.request.post_data_json)
        return json_response({"mfa_required": True, "challenge_id": "33333333-3333-4333-8333-333333333333", "masked_email": "st***@example.com", "resend_at": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat()})
    if path == "/staff/verify-login":
        mfa_calls.append(route.request.post_data_json)
        return json_response({"token": "staff-token", "name": "Edwin", "role": "admin"})
    if path == "/staff/me":
        profile_calls.append(route.request.method)
        return json_response({"name": "Edwin", "email": "staff@example.com", "role": "admin", "permissions": ["staff.access"]})
    if path == "/staff/change-password":
        password_change_calls.append(route.request.post_data_json)
        return json_response({"ok": True})
    if path == "/staff/dashboard":
        return json_response({"total_files": 2, "active_files": 2, "closed_files": 0, "opened_this_month": 1, "containers": 3, "trucks": 1, "pending_users": 1, "new_leads": 0, "unpaid": 10, "profitability": 0, "by_type": [], "recent": []})
    if path == "/staff/dashboard/operations":
        return json_response({"view": "consignments", "rows": [], "page": 1, "pages": 1, "total": 0})
    if path == "/staff/excel/job-files":
        return json_response([{"id": FILE["id"], "ref": FILE["ref"]}])
    if path == "/staff/operations/documents":
        if route.request.method == "POST":
            operations_document_registrations.append(route.request.post_data_json)
            return json_response({"id": "register-1"}, 201)
        return json_response([])
    if path.endswith("/documents/upload-signature"):
        payload = route.request.post_data_json
        document_upload_signatures.append(payload)
        public_id = f"alkabar-oasis/documents/{FILE['id']}/test-document.pdf"
        return json_response({
            "api_key": "test-key",
            "upload_url": "https://cloudinary.test/upload",
            "params": {"timestamp": 1, "public_id": public_id, "overwrite": "false"},
            "signature": "b" * 40,
            "filename": payload["filename"],
            "kind": payload["kind"],
        })
    if path.endswith("/documents") and route.request.method == "POST":
        uploaded_documents.append(route.request.post_data_json)
        return json_response({"id": "document-1"}, 201)
    if path == "/staff/files":
        if route.request.method == "POST":
            new_file_calls.append(route.request.post_data_json)
            return json_response({"id": FILE["id"], "ref": FILE["ref"]}, 201)
        return json_response([{"id": FILE["id"], "ref": FILE["ref"], "customer": "Demo", "route": "R", "stage_name": "In transit", "eta": None}])
    if path == "/staff/files/options":
        return json_response({"workflows": [{"value": "MBA-Uganda"}], "clerks": []})
    if path.startswith("/staff/files/"):
        return json_response(FILE)
    if path == "/staff/entities":
        if "role=transporter" in route.request.url:
            return json_response([{"id": "e2", "code": "TRA-1", "name": "Demo Transporter", "contact_name": "Sam", "phone": "+254700000000", "email": "transport@example.com", "role": "transporter"}])
        return json_response([{"id": "e1", "code": "CUS-1", "name": "Demo", "country": "KE"}])
    if path == "/staff/portal-users":
        return json_response([{"id": "u1", "name": "N", "email": "n@x.com", "phone": "1", "company_requested": "C", "email_verified_at": "2026-12-01"}])
    if path == "/staff/system-status":
        return json_response({"emailVerification": True, "smsVerification": True, "secureSiteUrl": True})
    if path == "/staff/leads":
        return json_response([])
    if path == "/staff/site" and route.request.method == "GET":
        return json_response({"settings": SETTINGS, "services": SERVICES})
    if path == "/staff/site" and route.request.method == "PUT":
        site_saves.append(route.request.post_data_json)
        return json_response({"ok": True})
    if path.startswith("/staff/services/") and route.request.method == "PUT":
        service_saves.append(route.request.post_data_json)
        return json_response({"ok": True})
    return json_response({"ok": True, "rows": []})


errors = []
with sync_playwright() as playwright:
    executable = os.environ.get("CHROMIUM_EXECUTABLE")
    browser = playwright.chromium.launch(executable_path=executable) if executable else playwright.chromium.launch()
    for name, viewport in (("desktop", {"width": 1600, "height": 900}), ("mobile", {"width": 390, "height": 800})):
        page = browser.new_page(viewport=viewport)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/api/**", api)
        page.route("https://cloudinary.test/upload", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({
                "public_id": f"alkabar-oasis/documents/{FILE['id']}/test-document.pdf",
                "version": 1,
                "format": "pdf",
                "signature": "a" * 40,
            }),
        ))
        page.route("http://t/site", lambda route: route.fulfill(content_type="text/html", body=SITE))
        page.route("http://t/portal/", lambda route: route.fulfill(content_type="text/html", body=PORTAL))
        page.route("http://t/erp", lambda route: route.fulfill(content_type="text/html", body=ERP))

        page.goto("http://t/site")
        page.wait_for_function("() => document.querySelector('.hero')?.innerText.includes('BUILDING TOMORROW')")
        assert page.locator(".brand small").inner_text() == "Investment & Logistics", "The website brand tagline is not the updated company tagline"
        assert "Container Depot" not in page.locator(".brand small").inner_text(), "The outdated Container Depot tagline is still visible"
        assert SETTINGS["hero_title"] in page.locator(".hero").inner_text(), "Homepage headline does not match the approved company introduction"
        assert "BUILDING TOMORROW." in page.locator(".hero").inner_text(), "Homepage tagline is missing"
        assert "At AlKabar Oasis Investment & Logistics Company, we are committed" in page.locator(".hero").inner_text(), "Homepage company introduction is missing"
        assert page.locator("#ft nav[aria-label='Footer navigation'] a").count() == 6, "Footer navigation missing"
        assert page.locator("#ft .footer-social a").count() == 3, "Footer social links missing"
        assert page.locator("#ft .footer-brand img").count() == 1, "Footer company logo missing"
        assert "Mombasa, Kenya" in page.locator("#ft").inner_text(), "Footer company contact missing"
        assert page.locator("#ft a[href='mailto:info@example.com']").count() == 1, "Footer email link missing"
        assert page.locator("#top-social a").count() == 3, "Configured social links are missing from the top bar"
        if name == "mobile":
            assert not page.locator("#th").is_visible(), "Desktop theme control should be replaced by the mobile menu control"
            page.locator("#bg").click()
            assert page.locator("#nav [data-theme-toggle]").is_visible(), "Mobile theme control is missing from the navigation drawer"
            page.locator("#nav [data-theme-toggle]").click()
        else:
            assert page.locator("#th").evaluate("e => e.parentElement.tagName.toLowerCase()") == "header", "Theme button is not in the header"
            assert page.locator("#th").is_visible(), "Theme button is not visible"
            assert not page.locator("#bg").is_visible(), "Desktop should not show the hamburger button"
        theme_before = page.evaluate("document.documentElement.dataset.theme || ''")
        (page.locator("#nav [data-theme-toggle]") if name == "mobile" else page.locator("#th")).click()
        assert page.evaluate("document.documentElement.dataset.theme") != theme_before, "Theme button did not toggle the page theme"
        if name == "mobile":
            assert page.locator("body").evaluate("e => e.classList.contains('menu')"), "Hamburger menu did not open"
            assert page.get_by_role("button", name="Close menu").is_visible(), "Mobile menu close button is missing"
            assert page.locator("#nav > .nav-group").count() >= 7, "Mobile navigation groups are missing"
            assert all(link.is_visible() for link in page.locator("#nav .nav-heading > a").all()), "Mobile navigation links are hidden"
            services_toggle = page.locator("#nav [data-nav-toggle]").nth(2)
            services_toggle.click()
            assert services_toggle.get_attribute("aria-expanded") == "true", "Mobile services submenu did not expand"
            assert services_toggle.locator("xpath=../..").locator(".mega-menu").is_visible(), "Mobile services submenu is hidden"
            drawer = page.locator("#nav").bounding_box()
            assert drawer and drawer["x"] > 0 and drawer["y"] == 0 and drawer["height"] >= 790, "Mobile drawer is not anchored to the viewport"
            assert not page.locator("#bg").is_visible(), "Hamburger remains visible while the drawer is open"
            assert page.locator(".footer-menu").first.evaluate("e => getComputedStyle(e).position") != "fixed", "Footer navigation is incorrectly fixed over the mobile drawer"
            page.get_by_role("button", name="Close menu").click()
            assert not page.locator("body").evaluate("e => e.classList.contains('menu')"), "X button did not close the menu"
            page.set_viewport_size({"width": 360, "height": 780})
            page.locator("#bg").click()
            assert page.locator("#nav > a").first.is_visible(), "Mobile drawer is hidden at a narrow phone width"
            page.get_by_role("button", name="Close menu").click()
        assert page.locator("#social-dock a").count() == 3, "Configured social/WhatsApp links missing"
        assert page.locator("#social-dock").evaluate("e => getComputedStyle(e).position") == "fixed"
        page.evaluate("location.hash = '#services'")
        page.wait_for_timeout(100)
        assert "Depot & Logistics Services" in page.inner_text("body"), "Public services route did not render"
        page.evaluate("location.hash = '#about'")
        page.wait_for_timeout(100)
        assert "Vision from the database" in page.inner_text("body"), "About copy did not use ERP settings"

        page.goto("http://t/portal/#verify=abcdefghijklmnopqrstuvwxyz123456")
        page.wait_for_timeout(200)
        assert page.get_by_role("button", name="Confirm email").count() == 1
        verify_count = len(verify_calls)
        assert verify_count == (0 if name == "desktop" else 1), "Unexpected verification request count"
        page.get_by_role("button", name="Confirm email").click()
        page.wait_for_timeout(100)
        assert len(verify_calls) == verify_count + 1 and "Email confirmed" in page.inner_text("body")

        page.goto("http://t/portal/#register")
        page.wait_for_timeout(100)
        page.locator('input[name="name"]').fill("A Client")
        page.locator('input[name="company"]').fill("Example Ltd")
        page.locator('input[name="email"]').fill("client@example.com")
        page.locator('input[name="phone"]').fill("+254700000000")
        page.locator('select[name="client_type"]').select_option(label="Importer")
        portal_password = page.locator('input[name="password"]')
        portal_password.fill("long-password-123")
        portal_password.locator("xpath=..").get_by_role("button", name="Show password").click()
        assert portal_password.get_attribute("type") == "text", "Portal password reveal control did not work"
        portal_password.locator("xpath=..").get_by_role("button", name="Hide password").click()
        assert portal_password.get_attribute("type") == "password", "Portal password hide control did not work"
        page.locator('input[name="confirm"]').fill("long-password-123")
        page.locator('input[name="terms"]').check()
        page.get_by_role("button", name="Create account").click()
        page.wait_for_timeout(100)
        assert len(registration_calls) == (1 if name == "desktop" else 2) and registration_calls[-1]["terms_accepted"] is True
        resend_count = len(resend_calls)
        page.get_by_role("button", name="Resend confirmation email").click()
        assert len(resend_calls) == resend_count + 1 and resend_calls[-1]["email"] == "client@example.com"
        page.get_by_role("link", name="Back to sign in").first.click()
        page.wait_for_selector("#login")
        page.locator('input[name="email"]').fill("client@example.com")
        page.locator('input[name="password"]').fill("long-password-123")
        progress = page.evaluate("""() => {
          const form = document.querySelector("#login");
          form.requestSubmit();
          const button = form.querySelector("button.primary");
          return { text: button.innerText, busy: button.getAttribute("aria-busy") };
        }""")
        assert "Signing in" in progress["text"] and progress["busy"] == "true", "Portal sign-in progress is not shown"
        page.wait_for_function("location.hash === '#portal'")

        page.goto("http://t/erp")
        page.wait_for_timeout(100)
        assert page.locator("#le").get_attribute("autocomplete") == "username", "Staff email should remain eligible for autofill"
        assert page.locator("#lp").get_attribute("autocomplete") == "off", "Staff password autofill and suggestions should be disabled"
        page.fill("#le", "staff@example.com")
        page.fill("#lp", "long-password")
        login_password = page.locator("#lp")
        login_password.locator("xpath=..").get_by_role("button", name="Show password").click()
        assert login_password.get_attribute("type") == "text", "ERP password reveal control did not work"
        login_password.locator("xpath=..").get_by_role("button", name="Hide password").click()
        assert login_password.get_attribute("type") == "password", "ERP password hide control did not work"
        login_progress = page.evaluate("""() => {
          A.login();
          return {
            text: document.querySelector("#staff-login-button").innerText,
            message: document.querySelector("#lm").textContent,
            busy: document.querySelector("#staff-login-button").getAttribute("aria-busy"),
          };
        }""")
        assert "Signing in" in login_progress["text"] and login_progress["busy"] == "true" and not login_progress["message"], "ERP sign-in progress is not shown on the button"
        page.wait_for_selector("#mfa-box:not([hidden])")
        assert page.locator("#staff-mfa-resend-button").is_disabled(), "Staff can resend a sign-in code before the two-minute cooldown"
        assert "You can resend a code in" in page.locator("#mfa-resend-countdown").inner_text(), "MFA resend countdown is not visible"
        page.evaluate("""() => {
          window.__originalDateNow = Date.now;
          Date.now = () => window.__originalDateNow() + 121000;
        }""")
        page.wait_for_function("() => !document.querySelector('#staff-mfa-resend-button').disabled")
        page.get_by_role("button", name="Resend code").click()
        page.wait_for_function("() => document.querySelector('#mfa-email').textContent.includes('A new code was sent')")
        assert staff_mfa_resend_calls[-1] == {"challenge_id": "22222222-2222-4222-8222-222222222222"}, "Resend did not use the active MFA challenge"
        page.evaluate("() => { Date.now = window.__originalDateNow; }")
        page.fill("#mfa-code", "123456")
        page.get_by_role("button", name="Verify and sign in").click()
        page.wait_for_timeout(500)
        assert mfa_calls[-1] == {"challenge_id": "33333333-3333-4333-8333-333333333333", "code": "123456"}
        assert "OPERATIONS CONTROL TOWER" in page.inner_text("body"), f"ERP dashboard did not load: {page.inner_text('body')}"
        for control in ("#help-button", "#fullscreen-button", "#notifications-button", "#apps-button", "#profile-button", "#logout-button"):
            assert page.locator(control).is_visible(), f"ERP toolbar control {control} is not visible at {name} viewport"
        header_box = page.locator(".top").bounding_box()
        for control in ("#help-button", "#fullscreen-button", "#apps-button", "#profile-button"):
            control_box = page.locator(control).bounding_box()
            assert page.locator(control).evaluate("e => e.closest('.top') !== null"), f"{control} is not aligned in the ERP header"
            assert header_box and control_box and header_box["y"] <= control_box["y"] and control_box["y"] + control_box["height"] <= header_box["y"] + header_box["height"], f"{control} falls outside the ERP header card"
        assert page.locator("#profile-button svg").count() == 1, "Profile control should use a generic user icon instead of initials"
        assert page.locator("#profile-button").inner_text().strip() == "", "Profile control still displays a name abbreviation"
        logout_box = page.locator("#logout-button").bounding_box()
        assert logout_box and logout_box["x"] >= 0 and logout_box["x"] + logout_box["width"] <= viewport["width"], f"ERP logout control overflows the {name} viewport"
        search_box = page.locator("#erp-global-search").bounding_box()
        assert search_box and search_box["width"] >= 180, "Global search does not expand into the available toolbar space"
        page.set_viewport_size({"width": 1280, "height": 800})
        assert page.locator("#logout-button").is_visible(), "ERP logout control is not visible on a smaller laptop viewport"
        small_laptop_logout_box = page.locator("#logout-button").bounding_box()
        assert small_laptop_logout_box and small_laptop_logout_box["x"] + small_laptop_logout_box["width"] <= 1280, "ERP logout control overflows a smaller laptop viewport"
        page.set_viewport_size(viewport)
        page.evaluate("location.hash = '#files'")
        page.wait_for_selector("#newfile")
        page.locator("#n_c").select_option("e1")
        page.locator("#n_b").fill("MEDU1234567")
        page.locator("#n_r").fill("Mombasa")
        page.locator("#n_m").fill("General cargo")
        page.locator("#n_carrier").fill("MSC")
        page.locator(".n_container").fill("TCLU3698803")
        page.locator("#newfile").get_by_role("button", name="Open file").click()
        page.wait_for_function("document.querySelector('#m h1')?.innerText.includes('AO-IM/2026/0001')")
        assert new_file_calls[-1]["customer_id"] == "e1"
        assert new_file_calls[-1]["bl_no"] == "MEDU1234567"
        assert new_file_calls[-1]["work_orders"][0]["container_no"] == "TCLU3698803"
        page.locator("#notifications-button").click()
        assert page.locator("#notifications-menu").is_visible(), "Notifications menu did not open"
        page.locator("#apps-button").click()
        assert page.locator("#apps-menu").is_visible(), "Apps menu did not open"
        page.locator("#profile-button").click()
        assert page.locator("#profile-menu").is_visible(), "Profile menu did not open"
        page.locator("#profile-menu").get_by_role("button", name="My Profile").click()
        page.wait_for_function("document.querySelector('#header-dialog').innerText.includes('staff@example.com')")
        assert profile_calls[-1] == "GET", "Profile menu did not load the authenticated account"
        page.locator("#header-dialog").get_by_role("button", name="Close").click()
        page.evaluate("location.hash = '#operations-documents'")
        page.wait_for_selector("#or-upload-file")
        page.locator("#or-upload-file").select_option(FILE["id"])
        page.locator("#or-upload-kind").fill("Transport contract — Alkabar")
        page.locator("#or-upload-file-input").set_input_files({
            "name": "transport-contract.pdf",
            "mimeType": "application/pdf",
            "buffer": b"synthetic pdf fixture",
        })
        page.get_by_role("button", name="Upload and add to register").click()
        page.wait_for_function("document.querySelector('.toast')?.innerText.includes('Document uploaded and added to the register')")
        assert document_upload_signatures[-1]["kind"] == "Transport contract — Alkabar"
        assert uploaded_documents[-1]["kind"] == "Transport contract — Alkabar"
        assert operations_document_registrations[-1]["file_id"] == FILE["id"]
        assert operations_document_registrations[-1]["document_id"] == "document-1"
        assert operations_document_registrations[-1]["status"] == "received"
        page.evaluate("location.hash = '#transport'")
        page.wait_for_function("() => document.querySelector('#m h1')?.innerText.includes('Transport Brokerage')")
        assert page.locator("#n_t").input_value() == "TRANSPORT", "Transport workspace did not default new files to the Transport type"
        assert page.locator("#ff_t").is_disabled(), "Transport workspace allows non-transport file types"
        page.evaluate(f"location.hash = '#file-{FILE['id']}'")
        page.wait_for_function("() => document.querySelector('#m h1')?.innerText.includes('AO-IM/2026/0001')")
        page.get_by_role("button", name="Transport", exact=True).click()
        page.wait_for_selector("#a_transporter")
        assert "Demo Transporter" in page.locator("#m").inner_text(), page.locator("#m").inner_text()
        assert page.locator("#a_transporter option[value='e2']").count() == 1
        page.evaluate("location.hash = '#dash'")
        page.locator("#profile-button").click()
        page.locator("#profile-menu").get_by_role("button", name="Change Password").click()
        page.locator("#current-password").fill("old-password-value")
        page.locator("#new-password").fill("new-password-value")
        new_password_eye = page.locator("#new-password").locator("xpath=..").get_by_role("button", name="Show password")
        new_password_eye.click()
        assert page.locator("#new-password").get_attribute("type") == "text", "Profile password reveal control did not work"
        page.locator("#confirm-password").fill("new-password-value")
        page.locator("#change-password-submit").click()
        page.wait_for_function("document.querySelector('#header-dialog').open === false")
        assert password_change_calls[-1] == {"current_password": "old-password-value", "new_password": "new-password-value"}
        page.locator("#help-button").click()
        assert page.locator("#header-dialog").is_visible() and "Help & Support" in page.locator("#header-dialog").inner_text(), "Help control did not open support details"
        page.locator("#header-dialog").get_by_role("button", name="Close").click()
        if name == "mobile":
            page.set_viewport_size({"width": 320, "height": 740})
            for control in ("#help-button", "#fullscreen-button", "#apps-button", "#profile-button", "#nav-toggle"):
                control_box = page.locator(control).bounding_box()
                assert page.locator(control).is_visible() and control_box and control_box["x"] >= 0 and control_box["x"] + control_box["width"] <= 320, f"{control} is clipped at 320px"
            page.set_viewport_size(viewport)
            page.locator("#nav-toggle").click()
            page.wait_for_timeout(300)
            page.locator("#nav .dl").nth(2).click()
            nested_group = page.locator(".nav-group-label:visible").first
            assert nested_group.count() == 1, "Mobile ERP nested navigation groups are missing"
            nested_group.click()
            assert nested_group.get_attribute("aria-expanded") == "true", "Mobile ERP nested navigation did not expand"
            assert nested_group.locator("xpath=..").locator(".nav-nested").is_visible(), "Mobile ERP nested links are hidden"
            page.locator("#nav-toggle").click()
        page.evaluate("location.hash = '#site'")
        page.wait_for_timeout(200)
        assert page.locator("#s_social_facebook").count() == 1, "ERP social link settings missing"
        assert page.locator(f"#v_d{SERVICE_ID}").count() == 1, "ERP service detail editor missing"
        page.locator("#s_social_facebook").fill("https://facebook.com/owner-page")
        page.get_by_role("button", name="Save website content").click()
        page.wait_for_timeout(100)
        assert site_saves[-1]["social_facebook"] == "https://facebook.com/owner-page"
        page.locator(f"#v_d{SERVICE_ID}").fill("Updated service detail copy")
        page.locator(f"button[onclick=\"A.svc('{SERVICE_ID}')\"]").click()
        page.wait_for_timeout(100)
        assert service_saves[-1]["details"] == "Updated service detail copy"

    browser.close()

assert not errors, errors
print("Frontend smoke passed: public site, portal auth/password flows, ERP account menus, and responsive toolbars.")
