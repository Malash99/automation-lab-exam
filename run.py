"""Start the exam desk:  python run.py

Installs what is missing into a private .venv folder, then opens the app in the browser.
Everything runs on this computer.
"""
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

if sys.version_info < (3, 9):
    sys.exit("Python 3.9 or newer is needed. Install it from https://www.python.org/downloads/ and run this again.")


def ready():
    try:
        import openpyxl  # noqa: F401
        from zoneinfo import ZoneInfo
        ZoneInfo("Africa/Cairo")
        if sys.platform == "win32":
            import win32com.client  # noqa: F401
        return True
    except Exception:
        return False


def install_and_restart():
    venv = HERE / ".venv"
    python = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if Path(sys.prefix).resolve() == venv.resolve():
        sys.exit("The needed packages could not be loaded. Delete the .venv folder and run this again.")
    if not python.exists():
        print("First run: setting up. This needs the internet once.")
        subprocess.check_call([sys.executable, "-m", "venv", str(venv)])
    if subprocess.call([str(python), "-c", "import runpy; m = runpy.run_path('run.py', run_name='check'); raise SystemExit(not m['ready']())"], cwd=HERE):
        print("Installing the needed packages...")
        subprocess.check_call([str(python), "-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", str(HERE / "requirements.txt")])
    raise SystemExit(subprocess.call([str(python), str(HERE / "run.py"), *sys.argv[1:]]))


if __name__ == "__main__":
    try:
        if not ready():
            install_and_restart()
        from server import main
        main()
    except subprocess.CalledProcessError:
        sys.exit("Setup failed. Check the internet connection and run this again.")
    except KeyboardInterrupt:
        print("\nStopped. All saved marks are in the Excel file.")
