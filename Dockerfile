FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080

WORKDIR /app

COPY pyproject.toml ./
RUN pip install --no-cache-dir \
    "fastapi>=0.115.0" \
    "uvicorn>=0.32.0" \
    "python-dotenv>=1.0.1" \
    "google-genai>=3.5.0" \
    "httpx>=0.28.0" \
    "psycopg[binary]>=3.2.0" \
    "cryptography>=43.0.0" \
    "pypdf>=5.0.0" \
    "python-multipart>=0.0.12"

COPY backend ./backend
COPY frontend ./frontend

CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
