import json
import os
from playwright.sync_api import sync_playwright


SITE = open("public/site/index.html", encoding="utf-8").read()
ERP = open("public/erp/index.html", encoding="utf-8").read()
FILE_ID = "11111111-1111-1111-1111-111111111111"
INTRO = (
    "Welcome to AlKabar Oasis Investment & Logistics Company. "
    "Connecting Opportunities. Delivering Excellence. Building Tomorrow. "
    "At AlKabar Oasis Investment & Logistics Company, we are committed to "
    "creating value through innovative investment solutions and reliable "
    "logistics services. We strive to bridge opportunities, connect markets "
    "and provide efficient business solutions that support growth, progress "
    "and lasting partnerships. With a strong focus on professionalism, "
    "integrity and customer satisfaction, we aim to deliver excellence in "
    "every endeavour."
)
SETTINGS = {
    "brand_name": "AlKabar Oasis",
    "hero_eyebrow": "Connecting Opportunities. Delivering Excellence.",
    "hero_1_text": "Connecting Opportunities. Delivering Excellence. Building Tomorrow.",
    "hero_title": "Welcome to AlKabar Oasis Investment & Logistics Company",
    "hero_text": INTRO,
}
JOB_COSTS = {
    "rows": [{
        "id": FILE_ID,
        "ref": "AO-IM/2026/0001",
        "workflow": "MBA-Uganda",
        "status": "active",
        "customer": "Demo Customer",
        "estimate_income": 100000,
        "estimate_expense": 70000,
        "actual_income": 100000,
        "actual_expense": 65000,
        "actual_disbursement": 10000,
    }],
    "count": 1,
}
DASHBOARD = {
    "total_files": 1,
    "active_files": 1,
    "closed_files": 0,
    "opened_this_month": 1,
    "containers": 1,
    "trucks": 0,
    "pending_users": 0,
    "new_leads": 0,
    "unpaid": 0,
    "profitability": 35000,
    "by_type": [],
    "recent": [],
}


def api(route):
    path = route.request.url.split("/api", 1)[1].split("?", 1)[0]

    def respond(data, status=200):
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(data),
        )

    if path == "/public/site":
        return respond({"settings": SETTINGS, "services": [], "stages": []})
    if path == "/staff/login":
        return respond({"token": "staff-token", "name": "Finance Tester", "role": "admin"})
    if path == "/staff/dashboard":
        return respond(DASHBOARD)
    if path == "/staff/finance/job-costing":
        return respond(JOB_COSTS)
    if path == "/staff/files":
        return respond([])
    if path == "/staff/entities":
        return respond([{"id": FILE_ID, "code": "CUS-1", "name": "Demo Customer"}])
    if path == "/staff/files/options":
        return respond({"workflows": [{"value": "MBA-Uganda"}], "clerks": []})
    return respond({"ok": True, "rows": []})


with sync_playwright() as playwright:
    executable = os.environ.get("CHROMIUM_EXECUTABLE")
    browser = (
        playwright.chromium.launch(executable_path=executable)
        if executable
        else playwright.chromium.launch()
    )
    page = browser.new_page(
        viewport={"width": 1280, "height": 800},
        reduced_motion="no-preference",
    )
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/api/**", api)
    page.route("**/assets/**", lambda route: route.abort())
    page.route("http://t/site", lambda route: route.fulfill(content_type="text/html", body=SITE))
    page.route("http://t/erp", lambda route: route.fulfill(content_type="text/html", body=ERP))

    page.goto("http://t/site")
    page.wait_for_timeout(300)
    hero = page.locator(".hero")
    assert SETTINGS["hero_title"] in hero.inner_text()
    assert "BUILDING TOMORROW." in hero.inner_text()
    assert "At AlKabar Oasis Investment & Logistics Company, we are committed" in hero.inner_text()
    assert page.locator(".hero-slide.active > .wrap").is_visible()
    assert page.locator(".hero-slide.active").evaluate(
        "element => getComputedStyle(element).opacity"
    ) == "1"
    image_layer = page.locator(".hero-slide.active").evaluate(
        "element => getComputedStyle(element, '::before').backgroundImage"
    )
    assert image_layer.startswith("url("), image_layer
    page.wait_for_timeout(4500)
    assert page.locator("#hero-index").inner_text() == "02", "Hero did not rotate automatically"
    assert page.locator(".hero-slide.active").count() == 1
    assert page.locator(".hero-slide.active > .wrap").is_visible()

    page.set_viewport_size({"width": 390, "height": 800})
    page.goto("http://t/site")
    page.wait_for_function("() => document.querySelector('.hero')?.innerText.includes('BUILDING TOMORROW')")
    assert page.locator(".hero-slide.active > .wrap").is_visible()

    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://t/erp")
    page.fill("#le", "staff@example.com")
    page.fill("#lp", "long-password")
    page.get_by_role("button", name="Sign in").click()
    page.wait_for_timeout(300)
    page.get_by_role("button", name="Finance").click()
    page.get_by_role("link", name="Job costing").click()
    page.wait_for_timeout(200)
    assert page.evaluate("location.hash") == "#job-costing"
    assert "Finance: Job Costing" in page.inner_text("body")
    assert "AO-IM/2026/0001" in page.inner_text("body")

    crm_routes = [
        ("KPA port charges", "kpa-port-charges"),
        ("Clearing agent", "clearing-agent"),
        ("KPA storage", "kpa-storage"),
        ("Shipping Line demurrage rent", "shipping-line-demurrage-rent"),
        ("KRA f147", "kra-f147"),
        ("Transport charger-Road/Railway/Air", "transport-charger"),
    ]
    for label, route in crm_routes:
        page.get_by_role("button", name="CRM").click()
        page.get_by_role("link", name=label).click()
        page.wait_for_timeout(100)
        assert page.evaluate("location.hash") == f"#{route}"
        assert label in page.inner_text("body")

    page.get_by_role("button", name="Operations").click()
    page.get_by_role("link", name="Files & transport documents").click()
    page.wait_for_timeout(200)
    assert "Operations: Files & Transport Documents" in page.inner_text("body")
    assert not errors, errors

    browser.close()

print("Finance and homepage smoke passed: company intro, automatic rotation, and ERP CRM/Finance/Operations routes.")
