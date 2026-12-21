# Automation project exam desk

Grades the project exam team by team and writes every mark straight into the Excel sheet. It runs only on this computer. There is no database and no account.

## Run it

Double-click `run.bat`, or in a terminal inside this folder:

```
.\run.bat
```

It opens in Chrome at http://127.0.0.1:8765. If Python or a package is missing, it is installed the first time, which needs the internet once. On macOS or Linux, use `python3 run.py`.

Keep the black window open while grading. Press Ctrl+C in it to stop.

## Marks

| Column added to the sheet | Meaning |
|---|---|
| Project (4) | One mark for the whole team |
| Oral (3) | Each student's own mark, in half marks |
| Report (3) | Added after exam day, in Grades |
| Total (10) | Worked out by Excel |
| Attendance | Present, absent with or without a reason, or excused |
| Reason, Team note, Marked at | Extra details |

- **Red** row: absent with no reason. The total is 0.
- **Yellow** row: absent with a reason. The total shows "Hold" until you review it.
- In **Grades**, choose "Excused, reason accepted" and set the marks. The colour goes away.

## Good to know

- You can keep the sheet open in Excel while grading. Marks appear in it live. While you are typing in a cell, new marks wait and save when you finish.
- Edits made in Excel show in the app after you save them there.
- Each start makes a copy of the sheet in `backups`.
- Session length, break length and section start times are in `config.json`.
- Prayer times are worked out for Cairo on the current day.
