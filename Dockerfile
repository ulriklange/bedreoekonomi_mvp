FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY requirements-local.txt ./requirements-local.txt
RUN python -m pip install --no-cache-dir -r requirements-local.txt

COPY app ./app
COPY web ./web

EXPOSE 8080

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
