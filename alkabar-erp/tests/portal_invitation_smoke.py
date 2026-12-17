import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PORTAL = (ROOT / "public" / "portal" / "index.html").read_text(encoding="utf-8")
ERP = (ROOT / "public" / "erp" / "index.html").read_text(encoding="utf-8")
INVITATION_TOKEN = "abcdefghijklmnopqrstuvwxyz123456"
complete_invitation_calls = []
create_client_calls = []


def handle(route):
    url = route.request.url
    method = route.request.method

    def respond(data, status=200):
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(data),
        )

    if url.startswith("http://t/portal") and "/api/" not in url:
        return route.fulfill(content_type="text/html", body=PORTAL)
    if url.startswith("http://t/erp") and "/api/" not in url:
        return route.fulfill(content_type="text/html", body=ERP)

    path = url.split("/api", 1)[1].split("?", 1)[0]
    if path == "/public/site":
        return respond({"settings": {}, "services": [], "stages": []})
    if path == "/portal/complete-invitation":
        complete_invitation_calls.append(route.request.post_data_json)
        return respond({"ok": True})
    if path == "/staff/portal-users" and method == "POST":
        create_client_calls.append(route.request.post_data_json)
        return respond({"message": "Client invitation sent."}, 201)
    if path == "/staff/portal-users":
        return respond([])
    if path == "/staff/entities":
        return respond([])
    if path == "/staff/system-status":
        return respond({
            "emailVerification": True,
            "smsVerification": True,
            "secureSiteUrl": True,
        })
    return respond({"ok": True, "rows": []})


with sync_playwright() as playwright:
    executable = os.environ.get("CHROMIUM_EXECUTABLE")
    browser = (
        playwright.chromium.launch(executable_path=executable)
        if executable
        else playwright.chromium.launch()
    )
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", handle)

    page.goto(f"http://t/portal/#invite={INVITATION_TOKEN}")
    page.locator('#invite input[name="password"]').fill("client-password-123")
    page.locator('#invite input[name="confirm"]').fill("client-password-123")
    page.locator('#invite input[name="terms"]').check()
    page.get_by_role("button", name="Set password and verify email").click()
    page.get_by_text("Email verified and password set").wait_for()
    assert complete_invitation_calls == [{
        "token": INVITATION_TOKEN,
        "password": "client-password-123",
        "terms_accepted": True,
    }]

    page.add_init_script(
        "sessionStorage.setItem('st','staff-token');"
        "sessionStorage.setItem('su', JSON.stringify({name:'Admin',role:'admin'}));"
    )
    page.goto("http://t/erp#approvals")
    page.locator("#portal-user-invite").wait_for()
    page.locator("#pu_name").fill("Invited Client")
    page.locator("#pu_email").fill("invited@example.com")
    page.locator("#pu_phone").fill("+254712345678")
    page.locator("#pu_company").fill("Example Client Ltd")
    page.locator("#pu_client_type").select_option(label="Importer")
    page.get_by_role("button", name="Send client invitation").click()
    page.wait_for_function(
        'document.body.innerText.includes("Client invitation sent.")'
    )
    assert create_client_calls == [{
        "name": "Invited Client",
        "email": "invited@example.com",
        "phone": "+254712345678",
        "company": "Example Client Ltd",
        "client_type": "Importer",
    }]
    assert not errors, errors
    browser.close()

print("Portal invitation smoke passed: ERP client registration and email password setup.")
