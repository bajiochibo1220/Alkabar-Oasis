import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


ERP = Path("public/erp/index.html").read_text(encoding="utf-8")
FILE_ID = "11111111-1111-1111-1111-111111111111"
WORK_ORDER_ID = "22222222-2222-2222-2222-222222222222"
rows = [
    {
        "work_order_id": WORK_ORDER_ID,
        "file_id": FILE_ID,
        "event_id": "33333333-3333-3333-3333-333333333333",
        "wo_no": "WO-1",
        "container_no": "DEMO1",
        "job_ref": "AO-IM/2026/0001",
        "workflow": "MBA-Uganda",
        "customer": "Example Customer",
        "last_event": "Documents received",
        "next_action": "Clear customs",
        "event_at": "2026-12-10T06:00:00.000Z",
        "status": "active",
    }
]
patch_calls = []
create_calls = []
refresh_calls = 0
login_role = "admin"


def api(route):
    global refresh_calls
    request = route.request
    parsed = urlsplit(request.url)
    path = parsed.path.split("/api", 1)[-1]

    def respond(data, status=200):
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(data),
        )

    if path == "/staff/login":
        return respond({"token": "staff-token", "name": "Sheet Tester", "role": login_role})
    if path == "/staff/dashboard":
        return respond({
            "total_files": 1, "active_files": 1, "closed_files": 0,
            "opened_this_month": 1, "containers": 1, "trucks": 0,
            "pending_users": 0, "new_leads": 0, "unpaid": 0,
            "profitability": 0, "by_type": [], "recent": [],
        })
    if path == "/staff/files/options":
        return respond({"workflows": [{"value": "MBA-Uganda"}], "clerks": []})
    if path.startswith("/staff/entities"):
        return respond([])
    if path == "/staff/reports/work-orders/options":
        return respond([{
            "id": FILE_ID,
            "ref": "AO-IM/2026/0001",
            "workflow": "MBA-Uganda",
            "customer": "Example Customer",
        }])
    if path == "/staff/reports/job-status":
        refresh_calls += 1
        return respond({"rows": rows, "count": len(rows)})
    if path == f"/staff/reports/work-orders/{WORK_ORDER_ID}" and request.method == "PATCH":
        patch_calls.append(request.post_data_json)
        rows[0].update(request.post_data_json)
        return respond({"ok": True})
    if path == "/staff/reports/work-orders" and request.method == "POST":
        create_calls.append(request.post_data_json)
        return respond({"id": "44444444-4444-4444-4444-444444444444", "wo_no": "WO-2"}, 201)
    return respond({"ok": True, "rows": []})


errors = []
with sync_playwright() as playwright:
    executable = os.environ.get("CHROMIUM_EXECUTABLE")
    browser = (
        playwright.chromium.launch(executable_path=executable)
        if executable
        else playwright.chromium.launch()
    )
    page = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/api/**", api)
    page.route("http://t/erp", lambda route: route.fulfill(content_type="text/html", body=ERP))
    page.goto("http://t/erp")
    page.locator("#le").fill("staff@example.com")
    page.locator("#lp").fill("long-password")
    page.get_by_role("button", name="Sign in").click()
    page.get_by_role("button", name="Reports").wait_for()
    page.get_by_role("button", name="Reports").click()
    page.get_by_role("button", name="Reports").hover()
    page.get_by_role("link", name="Job status").click()
    page.get_by_role("heading", name="Reports: Live Job Status Sheet").wait_for()

    container = page.locator('[data-sheet-field="container_no"]')
    with page.expect_request("**/api/staff/reports/work-orders/*"):
        container.fill("DEMO2")
        container.press("Tab")
    page.wait_for_function("() => document.querySelector('#sheet-sync-status')?.textContent.includes('Saved')")
    assert patch_calls[-1] == {"container_no": "DEMO2"}

    status = page.locator('[data-sheet-field="status"]')
    with page.expect_request("**/api/staff/reports/work-orders/*"):
        status.select_option("completed")
    page.wait_for_function("() => document.querySelector('#sheet-sync-status')?.textContent.includes('Saved')")
    assert patch_calls[-1] == {"status": "completed"}

    event_time = page.locator('[data-sheet-field="event_at"]')
    with page.expect_request("**/api/staff/reports/work-orders/*"):
        event_time.fill("2026-12-10T12:30")
        event_time.press("Tab")
    page.wait_for_function("() => document.querySelector('#sheet-sync-status')?.textContent.includes('Saved')")
    expected_event_time = page.evaluate("value => new Date(value).toISOString()", "2026-12-10T12:30")
    assert patch_calls[-1] == {"event_at": expected_event_time}

    page.locator("#sheet_file").select_option(FILE_ID)
    page.locator("#sheet_container").fill("NEWBOX1")
    page.locator("#sheet_size").fill("40HC")
    page.locator("#sheet_next").fill("Deliver to depot")
    page.get_by_role("button", name="Add row").click()
    assert create_calls[-1] == {
        "file_id": FILE_ID,
        "container_no": "NEWBOX1",
        "size_type": "40HC",
        "next_action": "Deliver to depot",
    }

    page.get_by_role("button", name="Reports").hover()
    page.get_by_role("link", name="Job status").click()
    page.get_by_role("button", name="Download Excel snapshot").wait_for()
    page.get_by_role("button", name="Refresh sheet").click()
    page.get_by_role("status").filter(has_text="Synced with ERP").wait_for()
    assert page.locator('[data-sheet-field="container_no"]').input_value() == "DEMO2"
    with page.expect_download() as download_info:
        page.get_by_role("button", name="Download Excel snapshot").click()
    download = download_info.value
    assert download.suggested_filename == "job-status-report.xls"
    workbook = Path(download.path()).read_text(encoding="utf-8")
    assert "<Workbook" in workbook and "Work Order" in workbook
    assert "DEMO2" in workbook
    assert refresh_calls >= 2
    assert not errors, errors

    login_role = "finance"
    finance_page = browser.new_page(viewport={"width": 1440, "height": 900})
    finance_page.route("**/api/**", api)
    finance_page.route("http://t/erp", lambda route: route.fulfill(content_type="text/html", body=ERP))
    finance_page.goto("http://t/erp")
    finance_page.locator("#le").fill("finance@example.com")
    finance_page.locator("#lp").fill("long-password")
    finance_page.get_by_role("button", name="Sign in").click()
    finance_page.get_by_role("button", name="Reports").wait_for()
    finance_page.get_by_role("button", name="Reports").hover()
    finance_page.get_by_role("link", name="Job status").click()
    finance_page.get_by_role("heading", name="Reports: Live Job Status Sheet").wait_for()
    assert finance_page.locator("[data-sheet-field]").count() == 0
    assert finance_page.locator("#sheet_file").count() == 0
    finance_page.close()
    browser.close()

print("Live report sheet smoke passed: inline saves, status/time edits, row creation, refresh, and Excel snapshot.")
