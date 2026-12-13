import json
import os
from playwright.sync_api import sync_playwright

SITE = open("public/site/index.html", encoding="utf-8").read()
PORTAL = open("public/portal/index.html", encoding="utf-8").read()
ERP = open("public/erp/index.html", encoding="utf-8").read()
SERVICE_ID = "11111111-1111-1111-1111-111111111111"
SETTINGS = {
    "brand_name": "Alkabar Oasis",
    "brand_tagline": "Investment Ltd",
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
    "stage": 4,
    "eta": "2026-12-09",
    "status": "active",
    "stage_name": "In transit",
    "commodity": "Machinery",
    "containers": [{"wo_no": "WO-1", "container_no": "DEMO1", "size_type": "40HC"}],
    "events": [{"stage": "In transit", "public_note": "Departed", "occurred_at": "2026-12-04T06:00:00Z", "visible_to_client": True, "stage_n": 4}],
    "trips": [{"id": "t1", "truck_plate": "KXX 1", "driver_name": "D", "driver_phone": "1", "status": "on_road", "last_location_text": "Nakuru", "progress_pct": 42}],
    "documents": [],
    "cost_lines": [],
    "invoices": [],
}

verify_calls = []
resend_calls = []
registration_calls = []
site_saves = []
service_saves = []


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
        return json_response({"token": "staff-token", "name": "Edwin", "role": "admin"})
    if path == "/staff/dashboard":
        return json_response({"total_files": 2, "active_files": 2, "closed_files": 0, "opened_this_month": 1, "containers": 3, "trucks": 1, "pending_users": 1, "new_leads": 0, "unpaid": 10, "profitability": 0, "by_type": [], "recent": []})
    if path == "/staff/files":
        return json_response([{"id": FILE["id"], "ref": FILE["ref"], "customer": "Demo", "route": "R", "stage_name": "In transit", "eta": None}])
    if path.startswith("/staff/files/"):
        return json_response(FILE)
    if path == "/staff/entities":
        return json_response([{"id": "e1", "code": "CUS-1", "name": "Demo", "country": "KE"}])
    if path == "/staff/portal-users":
        return json_response([{"id": "u1", "name": "N", "email": "n@x.com", "phone": "1", "company_requested": "C", "email_verified_at": "2026-12-01"}])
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
    for name, viewport in (("desktop", {"width": 1280, "height": 800}), ("mobile", {"width": 390, "height": 800})):
        page = browser.new_page(viewport=viewport)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/api/**", api)
        page.route("http://t/site", lambda route: route.fulfill(content_type="text/html", body=SITE))
        page.route("http://t/portal/", lambda route: route.fulfill(content_type="text/html", body=PORTAL))
        page.route("http://t/erp", lambda route: route.fulfill(content_type="text/html", body=ERP))

        page.goto("http://t/site")
        page.wait_for_function("() => document.querySelector('.hero')?.innerText.includes('BUILDING TOMORROW')")
        assert SETTINGS["hero_title"] in page.locator(".hero").inner_text(), "Homepage headline does not match the approved company introduction"
        assert "BUILDING TOMORROW." in page.locator(".hero").inner_text(), "Homepage tagline is missing"
        assert "At AlKabar Oasis Investment & Logistics Company, we are committed" in page.locator(".hero").inner_text(), "Homepage company introduction is missing"
        assert page.locator("#ft .footer-menu a").count() == 7, "Footer navigation missing"
        assert page.locator("#ft .footer-social-links a").count() == 3, "Footer social links missing"
        assert page.locator("#ft .footer-brand img").count() == 1, "Footer company logo missing"
        assert "Mombasa, Kenya" in page.locator("#ft").inner_text(), "Footer company contact missing"
        assert page.locator("#ft a[href='mailto:info@example.com']").count() == 1, "Footer email link missing"
        assert page.locator("#top-social a").count() == 3, "Configured social links are missing from the top bar"
        assert page.locator("#th").evaluate("e => e.parentElement.tagName.toLowerCase()") == "header", "Theme button is not in the header"
        assert page.locator("#th").is_visible(), "Theme button is not visible"
        if name == "mobile":
            gap = page.evaluate("() => {const a=document.querySelector('#bg').getBoundingClientRect(),b=document.querySelector('#th').getBoundingClientRect();return b.left-a.right;}")
            assert 0 <= gap <= 20, "Mobile theme button is not beside the menu button"
        else:
            assert not page.locator("#bg").is_visible(), "Desktop should not show the hamburger button"
        theme_before = page.evaluate("document.documentElement.dataset.theme || ''")
        page.locator("#th").click()
        assert page.evaluate("document.documentElement.dataset.theme") != theme_before, "Theme button did not toggle the page theme"
        if name == "mobile":
            page.locator("#bg").click()
            assert page.locator("body").evaluate("e => e.classList.contains('menu')"), "Hamburger menu did not open"
            assert page.get_by_role("button", name="Close menu").is_visible(), "Mobile menu close button is missing"
            assert page.locator("#nav > a").count() >= 7, "Mobile navigation links are missing"
            assert all(link.is_visible() for link in page.locator("#nav > a").all()), "Mobile navigation links are hidden"
            assert page.locator("#nav .dd > a").is_visible(), "Mobile services menu link is hidden"
            drawer = page.locator("#nav").bounding_box()
            assert drawer and drawer["x"] > 0 and drawer["y"] == 0 and drawer["height"] >= 790, "Mobile drawer is not anchored to the viewport"
            assert not page.locator("#bg").is_visible(), "Hamburger remains visible while the drawer is open"
            assert page.locator(".footer-menu").evaluate("e => getComputedStyle(e).position") != "fixed", "Footer navigation is incorrectly fixed over the mobile drawer"
            page.get_by_role("button", name="Close menu").click()
            assert not page.locator("body").evaluate("e => e.classList.contains('menu')"), "X button did not close the menu"
            page.set_viewport_size({"width": 360, "height": 780})
            page.locator("#bg").click()
            assert page.locator("#nav > a").first.is_visible(), "Mobile drawer is hidden at a narrow phone width"
            page.get_by_role("button", name="Close menu").click()
        assert page.locator("#social-dock a").count() == 3, "Configured social/WhatsApp links missing"
        assert page.locator("#social-dock").evaluate("e => getComputedStyle(e).position") == "fixed"
        page.locator(".service-card").click()
        assert "Service detail text from the ERP" in page.inner_text("body"), "Service card did not open its details"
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
        page.locator('select[name="client_type"]').select_option(label="Importer")
        page.locator('input[name="password"]').fill("long-password-123")
        page.locator('input[name="confirm"]').fill("long-password-123")
        page.locator('input[name="terms"]').check()
        page.get_by_role("button", name="Create account").click()
        page.wait_for_timeout(100)
        assert len(registration_calls) == (1 if name == "desktop" else 2) and registration_calls[-1]["terms_accepted"] is True
        resend_count = len(resend_calls)
        page.get_by_role("button", name="Resend confirmation email").click()
        assert len(resend_calls) == resend_count + 1 and resend_calls[-1]["email"] == "client@example.com"

        page.goto("http://t/erp")
        page.wait_for_timeout(100)
        page.fill("#le", "staff@example.com")
        page.fill("#lp", "long-password")
        page.locator("#login button").click()
        page.wait_for_timeout(500)
        assert "OPERATIONS CONTROL TOWER" in page.inner_text("body"), f"ERP dashboard did not load: {page.inner_text('body')}"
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
print("Frontend smoke passed: public site, fixed social links, service details, portal email flow, and ERP settings.")
