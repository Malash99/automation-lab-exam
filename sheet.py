"""Reads and writes the exam workbook. The Excel file is the only place marks live."""
import json
import os
import shutil
import sys
import threading
from datetime import datetime
from pathlib import Path

from openpyxl import load_workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

PRESENT, NO_REASON, HAS_REASON, EXCUSED = STATUSES = [
    "Present", "Absent, no reason", "Absent, has a reason", "Excused"]
LIMITS = {"project": 4, "oral": 3, "report": 3}
# Column headers added to the right of the existing ones.
HEADERS = {
    "project": "Project (4)", "oral": "Oral (3)", "report": "Report (3)", "total": "Total (10)",
    "status": "Attendance", "reason": "Reason", "note": "Team note", "marked": "Marked at"}
WIDTHS = {"project": 11, "oral": 9, "report": 11, "total": 11, "status": 21, "reason": 30, "note": 36, "marked": 17}
RED, YELLOW = "FFFF5B5B", "FFFFE600"


class SheetError(Exception):
    """A problem the person can fix; the text is shown to them."""


class Conflict(SheetError):
    """The workbook no longer matches what the browser is showing."""


def clean(value):
    return " ".join(str(value).split()) if value is not None else ""


def show_id(value):
    return str(int(value)) if isinstance(value, float) and value.is_integer() else clean(value)


class Sheet:
    def __init__(self, path):
        self.path = Path(path).resolve()
        self.pending_path = self.path.with_name(self.path.stem + ".pending.json")
        self.lock = threading.RLock()
        self.pending = []
        self.rev = 0
        if self.pending_path.exists():
            self.pending = json.loads(self.pending_path.read_text(encoding="utf-8"))
        self._load()

    # ---------- loading
    def _load(self):
        stamp = self.path.stat().st_mtime_ns
        self.wb = load_workbook(self.path, rich_text=True)
        self.stamp = stamp
        self.cols = {ws.title: self._find_columns(ws) for ws in self.wb}
        self.rows = {ws.title: self._find_teams(ws) for ws in self.wb}
        kept = []
        for change in self.pending:  # marks waiting for a locked file stay visible
            try:
                self._check(change)
            except SheetError:
                print(f"Skipped a waiting mark that no longer matches the sheet: {change}", file=sys.stderr)
                continue
            self._put(change)
            kept.append(change)
        self.pending = kept
        self.rev += 1

    def refresh(self):
        """Pick up edits made directly in Excel."""
        with self.lock:
            try:
                if self.path.stat().st_mtime_ns != self.stamp:
                    self._load()
            except (OSError, KeyError, ValueError, EOFError):
                pass  # Excel is part-way through saving; the next call will see it
            except Exception as error:  # zipfile.BadZipFile while Excel swaps the file
                if type(error).__name__ != "BadZipFile":
                    raise

    @staticmethod
    def _find_columns(ws):
        found = {clean(c.value).lower(): c.column for c in ws[1] if clean(c.value)}
        cols = {"team": found.get("teams"), "name": found.get("names"), "id": found.get("id"), "group": found.get("section")}
        if not cols["team"] or not cols["name"]:
            raise SheetError(f'The tab "{ws.title.strip()}" needs "Teams" and "Names" headers in row 1.')
        cols.update({key: found.get(title.lower()) for key, title in HEADERS.items()})
        return cols

    def _find_teams(self, ws):
        cols, team, out = self.cols[ws.title], None, []
        for row in range(2, ws.max_row + 1):
            number = ws.cell(row, cols["team"]).value
            if number is not None and clean(number):
                team = show_id(number)
            name = clean(ws.cell(row, cols["name"]).value)
            sid = show_id(ws.cell(row, cols["id"]).value) if cols["id"] else ""
            if team and (name or sid):
                out.append((row, team, name or f"No name ({sid})", sid))
        return out

    # ---------- first run
    def prepare(self):
        """Add the mark columns, the red and yellow rules and the totals, once."""
        with self.lock:
            if all(all(self.cols[ws.title][k] for k in HEADERS) for ws in self.wb):
                return False
            for ws in self.wb:
                cols = self.cols[ws.title]
                last = max(c.column for c in ws[1] if clean(c.value))
                for key, title in HEADERS.items():
                    if not cols[key]:
                        last += 1
                        cols[key] = last
                        cell = ws.cell(1, last, title)
                        cell.font = Font(name="Arial", bold=True)
                        ws.column_dimensions[get_column_letter(last)].width = WIDTHS[key]
                L = {k: get_column_letter(cols[k]) for k in HEADERS}
                end = max(ws.max_row, 200)
                for row, *_ in self.rows[ws.title]:
                    ws.cell(row, cols["total"]).value = (
                        f'=IF({L["status"]}{row}="{NO_REASON}",0,IF({L["status"]}{row}="{HAS_REASON}","Hold",'
                        f'IF(COUNT({L["project"]}{row}:{L["report"]}{row})=0,"",SUM({L["project"]}{row}:{L["report"]}{row}))))')
                    ws.cell(row, cols["total"]).font = Font(name="Arial", bold=True)
                    for key in ("reason", "note"):
                        ws.cell(row, cols[key]).alignment = Alignment(wrap_text=True, vertical="top")
                # Rules, not painted cells: the colour also follows edits made in Excel.
                name = get_column_letter(cols["name"])
                for area in (f"{name}2:{get_column_letter(cols['group'] or cols['name'])}{end}", f'{L["project"]}2:{L["reason"]}{end}'):
                    for status, colour in ((NO_REASON, RED), (HAS_REASON, YELLOW)):
                        ws.conditional_formatting.add(area, FormulaRule(
                            formula=[f'${L["status"]}2="{status}"'], stopIfTrue=True,
                            fill=PatternFill("solid", start_color=colour, end_color=colour)))
                # Two choices contain a comma, so the dropdown list has to come from cells.
                helper = get_column_letter(max(cols[k] for k in HEADERS) + 2)
                for i, status in enumerate(STATUSES, 1):
                    ws[f"{helper}{i}"] = status
                ws.column_dimensions[helper].hidden = True
                choice = DataValidation(type="list", formula1=f"${helper}$1:${helper}${len(STATUSES)}", allow_blank=True)
                ws.add_data_validation(choice)
                choice.add(f'{L["status"]}2:{L["status"]}{end}')
                ws.freeze_panes = ws.cell(2, cols["name"] + 1)
            self._save_file()
            return True

    def backup(self, keep=20):
        folder = self.path.parent / "backups"
        folder.mkdir(exist_ok=True)
        shutil.copy2(self.path, folder / f"{self.path.stem} {datetime.now():%Y-%m-%d %H%M%S}.xlsx")
        for old in sorted(folder.glob("*.xlsx"))[:-keep]:
            old.unlink()

    # ---------- reading
    def state(self):
        self.refresh()
        with self.lock:
            tabs = []
            for ws in self.wb:
                cols, teams = self.cols[ws.title], {}
                for row, team, name, sid in self.rows[ws.title]:
                    get = lambda key: ws.cell(row, cols[key]).value if cols[key] else None
                    number = lambda key: get(key) if isinstance(get(key), (int, float)) else None
                    status = clean(get("status"))
                    entry = teams.setdefault(team, {"n": team, "note": "", "students": []})
                    entry["note"] = entry["note"] or str(get("note") or "")
                    entry["students"].append({
                        "row": row, "name": name, "id": sid, "group": clean(get("group")),
                        "project": number("project"), "oral": number("oral"), "report": number("report"),
                        "status": status if status in STATUSES else "", "reason": str(get("reason") or ""),
                        "marked": clean(get("marked"))})
                tabs.append({"sheet": ws.title, "name": ws.title.strip().replace("Section1", "Section 1"), "teams": list(teams.values())})
            return {"rev": self.rev, "file": self.path.name, "waiting": len(self.pending), "tabs": tabs}

    # ---------- writing
    def _check(self, change):
        sheet, row, field = change.get("sheet"), change.get("row"), change.get("field")
        if sheet not in self.rows:
            raise Conflict("That tab is no longer in the sheet. Reload the page.")
        known = {r: name for r, _, name, _ in self.rows[sheet]}
        if not isinstance(row, int) or known.get(row) != change.get("name"):
            raise Conflict("The rows in the sheet have moved. The page has been refreshed, so enter that mark again.")
        value = change.get("value")
        if field in LIMITS:
            ok = value is None or (type(value) in (int, float) and 0 <= value <= LIMITS[field] and value * 2 == int(value * 2))
        elif field == "status":
            ok = value is None or value in STATUSES
        elif field in ("reason", "note", "marked"):
            ok = isinstance(value, str) and len(value) <= 1000
        else:
            ok = False
        if not ok:
            raise SheetError(f"{field} cannot be set to {value!r}.")

    def _put(self, change):
        cell = self.wb[change["sheet"]].cell(change["row"], self.cols[change["sheet"]][change["field"]])
        value = change["value"]
        cell.value = value if value != "" else None
        if isinstance(value, str) and value:
            cell.data_type = "s"  # a note starting with "=" stays text

    def apply(self, changes):
        with self.lock:
            self.refresh()
            for change in changes:
                self._check(change)
            changes = [{k: c[k] for k in ("sheet", "row", "name", "field", "value")} for c in changes]
            stamp = f"{datetime.now():%Y-%m-%d %H:%M}"
            for row in {(c["sheet"], c["row"], c["name"]) for c in changes if c["field"] != "note"}:
                if not self.wb[row[0]].cell(row[1], self.cols[row[0]]["marked"]).value:
                    changes.append({"sheet": row[0], "row": row[1], "name": row[2], "field": "marked", "value": stamp})
            for change in changes:
                self._put(change)
            self.pending += changes
            self.rev += 1
            self.flush()

    def flush(self):
        """Save waiting marks. True when everything is in the Excel file."""
        with self.lock:
            if not self.pending:
                return True
            self.pending_path.write_text(json.dumps(self.pending, ensure_ascii=False), encoding="utf-8")
            try:
                if self.path.stat().st_mtime_ns != self.stamp:
                    self._load()  # keep edits saved from Excel in between
                self._save_file()
            except PermissionError:  # open in Excel
                if not self._write_through_excel():
                    return False
                self.pending = []
                self.refresh()
            self.pending = []
            self.pending_path.unlink(missing_ok=True)
            self.rev += 1
            return True

    def _save_file(self):
        temp = self.path.with_name(f"~{self.path.stem}.saving.xlsx")
        try:
            self.wb.save(temp)
            os.replace(temp, self.path)
        finally:
            temp.unlink(missing_ok=True)
        self.stamp = self.path.stat().st_mtime_ns

    def _write_through_excel(self):
        """The file is open in Excel, so type the marks into that window and save it there."""
        if sys.platform != "win32":
            return False
        try:
            import pythoncom
            import win32com.client
        except ImportError:
            return False
        pythoncom.CoInitialize()
        book = cell = table = context = name = None
        try:
            table, context = pythoncom.GetRunningObjectTable(), pythoncom.CreateBindCtx(0)
            for name in table.EnumRunning():  # every open document, in any Excel window
                if os.path.normcase(name.GetDisplayName(context, None)) == os.path.normcase(str(self.path)):
                    book = win32com.client.Dispatch(table.GetObject(name).QueryInterface(pythoncom.IID_IDispatch))
                    break
            if book is None or book.ReadOnly:
                return False
            for c in self.pending:
                cell = book.Worksheets(c["sheet"]).Cells(c["row"], self.cols[c["sheet"]][c["field"]])
                value = c["value"]
                if value in (None, ""):
                    cell.ClearContents()
                elif isinstance(value, str):
                    cell.Value = "'" + value  # stored as text, never as a formula
                else:
                    cell.Value = value
            book.Save()
            return True
        except (pythoncom.com_error, AttributeError):  # someone is typing in a cell; the retry loop tries again
            return False
        finally:
            book = cell = table = context = name = None
            pythoncom.CoUninitialize()
