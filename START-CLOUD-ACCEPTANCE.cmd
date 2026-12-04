@echo off
cd /d "%~dp0"
start "ALGORY cloud acceptance" /min python -B scripts\azure\acceptance_dashboard.py --open
