# Quick Note Application

A simple one-page note-taking web app built with Flask and SQLite.

## Features

- Create and view notes on a single page without reloading (`fetch()`).
- Notes are stored in a local SQLite database (`notes.db`) and persist across server restarts.
- Notes are displayed newest first.
- Empty or whitespace-only notes are rejected on the server (`400 Bad Request`).

## Setup & Run

1. **Clone the repository** (or navigate to `quick-note-app`):
   ```bash
   cd quick-note-app
   ```

2. **Create and activate a virtual environment** (recommended):
   ```bash
   python -m venv venv
   # Windows
   venv\Scripts\activate
   # macOS/Linux
   source venv/bin/activate
   ```

3. **Install dependencies**:
   ```bash
   pip install -r requirements.txt
   ```

4. **Run the application**:
   ```bash
   python app.py
   ```

5. Open your browser and go to `http://127.0.0.1:5000`.

## API Endpoints

- `GET /notes` — Returns all saved notes as JSON, ordered newest first.
- `POST /notes` — Saves a new note (`{"text": "Your note"}`). Returns `400` if `text` is missing or empty.

## Screenshot

> Add a screenshot of the running app here (e.g., `![Quick Note App](screenshot.png)`).
