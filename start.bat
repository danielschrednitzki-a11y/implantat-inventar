@echo off
REM Implantat-Inventar starten (Windows-Server/PC im Kliniknetz)
REM Pfad zum Netzlaufwerk anpassen (UNC-Pfad empfohlen, Laufwerksbuchstaben gelten nicht für Dienste):
set INVENTAR_DATA_DIR=\\fileserver\OP\Implantat-Inventar
REM Optional KI-Erkennung (nur nach Freigabe durch IT/Datenschutz):
REM set ANTHROPIC_API_KEY=...
cd /d %~dp0
if not exist .venv (
  py -3 -m venv .venv
  .venv\Scripts\pip install -r requirements.txt
)
.venv\Scripts\uvicorn app.main:app --host 0.0.0.0 --port 8080
