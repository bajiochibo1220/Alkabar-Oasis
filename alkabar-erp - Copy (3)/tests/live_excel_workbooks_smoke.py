import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


ERP = Path("public/erp/index.html").read_text(encoding="utf-8")
STAFF_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
JOB_ID = "11111111-1111-1111-1111-111111111111"
WORKBOOK_ID = "22222222-2222-2222-2222-222222222222"
ROW_ID = "33333333-3333-3333-3333-333333333333"


def column_label(position):
    value = position + 1
    label = ""
    while value:
        value, remainder = divmod(value - 1, 26)
        label = chr(65 + remainder) + label
    return label


def row_id(position):
    return ROW_ID if position == 0 else f"33333333-3333-3333-3333-{position:012d}"


columns = [
    {
        "id": f"44444444-4444-4444-4444-{position + 441:012d}",
        "label": column_label(position),
        "position": position,
    }
    for position in range(40)
]
cells = {}
rows = []
workbooks = []
created_requests = []
cell_requests = []
row_requests = []
link_requests = []
excel_job_files = [{
    "id": JOB_ID,
    "ref": "AO-IM/2026/0001",
    "workflow": "MBA-Uganda",
    "customer": "Example Customer",
}]
job_status = [{
    "work_order_id": ROW_ID,
    "file_id": JOB_ID,
    "wo_no": "WO-1",
    "container_no": "DEMO1",
    "job_ref": "AO-IM/2026/0001",
    "workflow": "MBA-Uganda",
    "customer": "Example Customer",
    "last_event": "Documents received",
    "next_action": "Clear customs",
    "event_at": "2026-12-10T06:00:00.000Z",
    "status": "active",
}]
login_role = "admin"


def workbook_document():
    return {
        "id": WORKBOOK_ID,
        "name": "Daily logistics",
        "created_by": STAFF_ID,
        "can_manage": True,
        "creator_name": "Sheet Tester",
        "columns": columns,
        "rows": [
            {
                "id": row["id"],
                "position": row["position"],
                "linked_job_file_id": row["linked_job_file_id"],
                "job_ref": next(
                    (file["ref"] for file in excel_job_files if file["id"] == row["linked_job_file_id"]),
                    None,
                ),
                "cells": {
                    key: value
                    for (cell_row_id, key), value in cells.items()
                    if cell_row_id == row["id"]
                },
            }
            for row in rows
        ],
    }


def api(route):
    request = route.request
    parsed = urlsplit(request.url)
    path = parsed.path.split("/api", 1)[-1]
    method = request.method

    def respond(data, status=200):
        route.fulfill(status=status, content_type="application/json", body=json.dumps(data))

    if path == "/staff/login":
        return respond({
            "token": "staff-token", "id": STAFF_ID,
            "name": "Sheet Tester", "role": login_role,
        })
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
    if path == "/staff/reports/job-status":
        return respond({"rows": job_status, "count": len(job_status)})
    if path == "/staff/excel/job-files":
        return respond(excel_job_files)
    if path == "/staff/excel/workbooks" and method == "GET":
        return respond([{
            "id": WORKBOOK_ID, "name": "Daily logistics", "created_by": STAFF_ID,
            "can_manage": True, "creator_name": "Sheet Tester",
            "updated_at": "2026-12-10T06:00:00.000Z",
        }] if workbooks else [])
    if path == "/staff/excel/workbooks" and method == "POST":
        created_requests.append(request.post_data_json)
        workbooks.append(request.post_data_json)
        rows.extend({
            "id": row_id(position),
            "position": position,
            "linked_job_file_id": None,
        } for position in range(100))
        return respond({
            "id": WORKBOOK_ID, "name": "Daily logistics",
            "created_by": STAFF_ID, "created_at": "2026-12-10T06:00:00.000Z",
        }, 201)
    if path == f"/staff/excel/workbooks/{WORKBOOK_ID}" and method == "GET":
        return respond(workbook_document())
    if path == f"/staff/excel/workbooks/{WORKBOOK_ID}/rows" and method == "POST":
        row_requests.append(request.post_data_json)
        start = len(rows)
        additions = []
        for position in range(start, start + request.post_data_json["count"]):
            row = {
                "id": row_id(position),
                "position": position,
                "linked_job_file_id": None,
            }
            rows.append(row)
            additions.append(row)
        return respond({"rows": additions}, 201)
    if (
        path.startswith(f"/staff/excel/workbooks/{WORKBOOK_ID}/rows/")
        and "/cells/" not in path
        and method == "PATCH"
    ):
        row_key = path.rsplit("/", 1)[1]
        link_requests.append(request.post_data_json)
        next(row for row in rows if row["id"] == row_key)["linked_job_file_id"] = (
            request.post_data_json["linked_job_file_id"]
        )
        return respond({"ok": True})
    if path.startswith(f"/staff/excel/workbooks/{WORKBOOK_ID}/rows/") and "/cells/" in path and method == "PATCH":
        row_path, column_id = path.rsplit("/cells/", 1)
        cell_row_id = row_path.rsplit("/", 1)[1]
        cell_requests.append(request.post_data_json)
        cell_key = (cell_row_id, column_id)
        if cells.get(cell_key, "") != request.post_data_json["expected"]:
            return respond({"error": "This cell changed since you opened it."}, 409)
        cells[cell_key] = request.post_data_json["value"]
        return respond({"ok": True, "value": cells[cell_key]})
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
    page.get_by_role("heading", name="Reports: Job Status").wait_for()
    assert page.locator(".workbook-cell").count() == 0
    assert page.get_by_role("button", name="Download Excel snapshot").count() == 0

    page.get_by_role("button", name="Reports").hover()
    page.get_by_role("link", name="Excel").click()
    page.get_by_role("heading", name="Reports: Excel").wait_for()
    page.once("dialog", lambda dialog: dialog.accept("Daily logistics"))
    page.get_by_role("button", name="New workbook").click()
    page.get_by_role("heading", name="Daily logistics").wait_for()
    assert created_requests == [{"name": "Daily logistics"}]
    assert page.locator("#sheet_file").count() == 0
    assert page.get_by_role("columnheader", name="A", exact=True).count() == 1
    assert page.get_by_role("columnheader", name="AN", exact=True).count() == 1
    assert page.locator('[aria-label="A1"]').count() == 1
    assert page.locator('[aria-label="AN100"]').count() == 1
    assert page.get_by_role("button", name="Add row").count() == 0
    assert page.get_by_role("button", name="Add column").count() == 0

    cell_b1 = page.get_by_role("textbox", name="B1", exact=True)
    with page.expect_request("**/cells/**"):
        cell_b1.fill("Port clearance")
        cell_b1.press("Tab")
    assert cell_requests[-1] == {"value": "Port clearance", "expected": ""}

    page.get_by_role("button", name="Select row 1", exact=True).click()
    with page.expect_request(f"**/rows/{ROW_ID}"):
        page.get_by_label("Optional ERP job for selected row").select_option(JOB_ID)
    page.locator(".toast").filter(has_text="ERP job reference updated").wait_for()
    assert link_requests[-1] == {"linked_job_file_id": JOB_ID}

    with page.expect_request(f"**/excel/workbooks/{WORKBOOK_ID}/rows") as expansion_request:
        cell_a100 = page.get_by_role("textbox", name="A100", exact=True)
        cell_a100.click()
    page.wait_for_function("() => document.querySelectorAll('[data-workbook-row]').length === 200")
    assert expansion_request.value.post_data_json == {"count": 100}
    assert row_requests == [{"count": 100}]
    cell_a100.press("Enter")
    page.wait_for_function(
        "() => document.activeElement?.getAttribute('aria-label') === 'A101'"
    )

    cells[(ROW_ID, columns[1]["id"])] = "Updated by another user"
    page.get_by_role("button", name="Refresh").click()
    page.wait_for_function(
        "() => document.querySelector('[aria-label=\"B1\"]')?.value === 'Updated by another user'"
    )
    assert page.get_by_role("textbox", name="B1", exact=True).input_value() == "Updated by another user"

    with page.expect_download() as download_info:
        page.get_by_role("button", name="Download Excel snapshot").click()
    download = download_info.value
    assert download.suggested_filename == "daily-logistics.xls"
    excel_snapshot = Path(download.path()).read_text(encoding="utf-8")
    assert "<Workbook" in excel_snapshot and "<Data ss:Type=\"String\">A</Data>" in excel_snapshot
    assert "Updated by another user" in excel_snapshot

    cells[(ROW_ID, columns[2]["id"])] = "=2+2"
    with page.expect_download() as download_info:
        page.get_by_role("button", name="Download CSV").click()
    csv_download = download_info.value
    assert csv_download.suggested_filename == "daily-logistics.csv"
    assert "'=2+2" in Path(csv_download.path()).read_text(encoding="utf-8")
    assert not errors, errors
    browser.close()

print("Live Excel workbook smoke passed: direct grid entry, automatic row growth, autosave, optional job links, sync, and exports.")
