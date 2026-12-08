import json
import os
from playwright.sync_api import sync_playwright


PORTAL = open("public/portal/index.html", encoding="utf-8").read()
ERP = open("public/erp/index.html", encoding="utf-8").read()
EMAIL = "retry@example.com"
register_calls = []
phone_resends = []
phone_checks = []
email_resends = []
forgot_calls = []
reset_calls = []


def api(route):
    path = route.request.url.split("/api", 1)[1].split("?", 1)[0]

    def respond(data, status=200):
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(data),
        )

    if path == "/public/site":
        return respond({"settings": {}, "services": [], "stages": []})
    if path == "/portal/register":
        register_calls.append(route.request.post_data_json)
        if len(register_calls) == 1:
            return respond(
                {"error": "Your account is saved, but one or more verification messages could not be sent. Use the resend options or contact support."},
                503,
            )
        return respond({"ok": True}, 202)
    if path == "/portal/resend-phone-code":
        phone_resends.append(route.request.post_data_json)
        return respond({"ok": True}, 202)
    if path == "/portal/verify-phone":
        phone_checks.append(route.request.post_data_json)
        if route.request.post_data_json["code"] == "0000":
            return respond({"error": "The code is invalid or expired."}, 400)
        return respond({"ok": True}, 200)
    if path == "/portal/resend-verification":
        email_resends.append(route.request.post_data_json)
        return respond({"ok": True}, 202)
    if path == "/portal/forgot-password":
        forgot_calls.append(route.request.post_data_json)
        return respond({"ok": True}, 202)
    if path == "/portal/reset-password":
        reset_calls.append(route.request.post_data_json)
        return respond({"ok": True}, 200)
    if path == "/portal/login":
        return respond({"error": "Please verify your phone number using the SMS code."}, 403)
    if path == "/portal/verify":
        return respond({"ok": True}, 200)
    if path == "/staff/login":
        return respond({"token": "staff-token", "name": "Admin User", "role": "admin"})
    if path == "/staff/dashboard":
        return respond({
            "total_files": 0, "active_files": 0, "closed_files": 0,
            "opened_this_month": 0, "containers": 0, "trucks": 0,
            "pending_users": 0, "new_leads": 0, "unpaid": 0,
            "profitability": 0, "by_type": [], "recent": [],
        })
    if path == "/staff/security-logins":
        return respond({
            "count": 2,
            "rows": [
                {
                    "id": 2,
                    "actor_type": "portal",
                    "action": "auth.login",
                    "account": "client@example.com",
                    "outcome": "invalid_credentials",
                    "location": "Mombasa, KE",
                    "device_type": "Mobile",
                    "browser": "Chrome",
                    "platform": "Android",
                    "at": "2026-12-08T06:00:00Z",
                },
                {
                    "id": 1,
                    "actor_type": "staff",
                    "action": "auth.login",
                    "account": "admin@example.com",
                    "outcome": "success",
                    "location": "Unknown",
                    "device_type": "Desktop",
                    "browser": "Edge",
                    "platform": "Windows",
                    "at": "2026-12-08T05:00:00Z",
                },
            ],
        })
    return respond({"ok": True, "rows": []})


with sync_playwright() as playwright:
    executable = os.environ.get("CHROMIUM_EXECUTABLE")
    browser = (
        playwright.chromium.launch(executable_path=executable)
        if executable
        else playwright.chromium.launch()
    )
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/api/**", api)
    page.route("http://t/portal/", lambda route: route.fulfill(content_type="text/html", body=PORTAL))
    page.route("http://t/erp", lambda route: route.fulfill(content_type="text/html", body=ERP))

    page.goto("http://t/portal/#register")
    page.locator('input[name="name"]').fill("Test Client")
    page.locator('input[name="company"]').fill("Example Ltd")
    page.locator('input[name="email"]').fill(EMAIL)
    page.locator('input[name="phone"]').fill("+254712345678")
    page.locator('select[name="client_type"]').select_option(label="Importer")
    page.locator('input[name="password"]').fill("long-password-123")
    page.locator('input[name="confirm"]').fill("long-password-123")
    page.locator('input[name="terms"]').check()
    page.get_by_role("button", name="Create account").click()
    page.wait_for_timeout(100)
    assert "account is saved" in page.inner_text("body").lower()
    assert page.locator("#phone_verify").is_visible()

    page.get_by_role("button", name="Resend SMS code").click()
    assert phone_resends[-1] == {"email": EMAIL}
    page.get_by_role("button", name="Resend confirmation email").click()
    assert email_resends[-1] == {"email": EMAIL}
    assert page.locator("#phone_verify").is_visible(), "Email resend should preserve the SMS verification form"

    page.locator('#phone_verify input[name="code"]').fill("0000")
    page.get_by_role("button", name="Verify phone").click()
    page.wait_for_timeout(100)
    assert phone_checks and phone_checks[-1]["code"] == "0000", {
        "checks": phone_checks,
        "form_valid": page.locator("#phone_verify").evaluate("form => form.checkValidity()"),
        "errors": errors,
        "body": page.inner_text("body"),
    }
    assert "invalid or expired" in page.inner_text("body").lower(), page.inner_text("body")
    assert page.locator("#phone_verify").is_visible(), "Invalid SMS code should preserve the retry form"
    page.locator('#phone_verify input[name="code"]').fill("123456")
    page.get_by_role("button", name="Verify phone").click()
    assert phone_checks[-1] == {"email": EMAIL, "code": "123456"}
    page.get_by_text("Phone number verified").wait_for()
    assert "Phone number verified" in page.inner_text("body")

    page.get_by_role("link", name="Back to sign in").first.click()
    page.get_by_role("link", name="Create an account").click()
    page.locator('input[name="name"]').fill("Test Client")
    page.locator('input[name="company"]').fill("Example Ltd")
    page.locator('input[name="email"]').fill(EMAIL)
    page.locator('input[name="phone"]').fill("+254712345678")
    page.locator('select[name="client_type"]').select_option(label="Importer")
    page.locator('input[name="password"]').fill("long-password-123")
    page.locator('input[name="confirm"]').fill("long-password-123")
    page.locator('input[name="terms"]').check()
    page.get_by_role("button", name="Create account").click()
    page.wait_for_timeout(100)
    assert len(register_calls) == 2
    assert page.locator("#phone_verify").is_visible()

    page.get_by_role("link", name="Back to sign in").first.click()
    page.get_by_role("link", name="Forgot password?").click()
    page.locator('#forgot input[name="email"]').fill("client@example.com")
    page.get_by_role("button", name="Send reset link").click()
    assert forgot_calls[-1] == {"email": "client@example.com"}
    page.get_by_text("If that email has a portal account").wait_for()
    assert "if that email has a portal account" in page.inner_text("body").lower()

    page.goto("http://t/portal/#reset=abcdefghijklmnopqrstuvwxyz123456")
    page.locator('#reset input[name="password"]').fill("new-password-123")
    page.get_by_role("button", name="Save new password").click()
    assert reset_calls[-1] == {
        "token": "abcdefghijklmnopqrstuvwxyz123456",
        "password": "new-password-123",
    }
    page.get_by_text("Password updated").wait_for()
    assert "Password updated" in page.inner_text("body")

    page.goto("http://t/portal/#login")
    page.locator('#login input[name="email"]').fill("client@example.com")
    page.locator('#login input[name="password"]').fill("account-password")
    page.get_by_role("button", name="Sign in to portal").click()
    page.wait_for_timeout(100)
    assert "verify your phone" in page.inner_text("body").lower()
    page.get_by_role("link", name="Verify phone or request a new SMS code").click()
    page.locator('#phone_verify input[name="email"]').fill("client@example.com")
    page.get_by_role("button", name="Resend SMS code").click()
    assert phone_resends[-1] == {"email": "client@example.com"}

    page.goto("http://t/erp")
    page.locator("#le").fill("admin@example.com")
    page.locator("#lp").fill("admin-password")
    page.get_by_role("button", name="Sign in").click()
    page.wait_for_timeout(150)
    page.get_by_role("button", name="System").click()
    page.get_by_role("link", name="Security login activity").click()
    page.wait_for_timeout(100)
    assert "Security: Login Activity" in page.inner_text("body")
    assert "Mombasa, KE" in page.inner_text("body")
    assert "Mobile" in page.inner_text("body")
    assert "Chrome · Android" in page.inner_text("body")
    assert "invalid credentials" in page.inner_text("body").lower()

    assert not errors, errors
    browser.close()

print("Portal auth smoke passed: registration recovery, SMS verification/resend, password recovery, and security activity.")
