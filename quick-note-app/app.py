import os
import sqlite3
from datetime import datetime, timezone
from flask import Flask, jsonify, render_template, request

app = Flask(__name__)

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "notes.db")


def get_db_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with get_db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                text TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


init_db()


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/notes", methods=["GET"])
def get_notes():
    with get_db_connection() as conn:
        rows = conn.execute(
            "SELECT id, text, created_at FROM notes ORDER BY id DESC"
        ).fetchall()
    notes = [
        {"id": row["id"], "text": row["text"], "created_at": row["created_at"]}
        for row in rows
    ]
    return jsonify(notes), 200


@app.route("/notes", methods=["POST"])
def create_note():
    data = request.get_json(silent=True) or {}
    text = data.get("text")

    if not isinstance(text, str) or not text.strip():
        return jsonify({"error": "Note text cannot be empty."}), 400

    cleaned_text = text.strip()
    created_at = datetime.now(timezone.utc).isoformat()

    with get_db_connection() as conn:
        cursor = conn.execute(
            "INSERT INTO notes (text, created_at) VALUES (?, ?)",
            (cleaned_text, created_at),
        )
        conn.commit()
        note_id = cursor.lastrowid

    return (
        jsonify({"id": note_id, "text": cleaned_text, "created_at": created_at}),
        201,
    )


if __name__ == "__main__":
    app.run(debug=True, port=5000)
