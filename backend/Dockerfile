# Build from the repo root (the diagnosis model lives in ml/results):
#   docker build -f backend/Dockerfile -t spandan-api .
FROM python:3.12-slim

# ffmpeg converts the owner's voice recordings; nothing else is installed
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 spandan

WORKDIR /srv/backend
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ /srv/backend/
# config.py points at ../ml/results/<file> relative to backend/
COPY ml/results/diagnosis-ens-v3.joblib ml/results/rul_config_v1.json /srv/ml/results/
# var: voice notes and replies; app/voice/cache: fixed phrases made on first use
RUN mkdir -p /srv/backend/var && chown -R spandan /srv/backend/var /srv/backend/app/voice/cache

USER spandan
EXPOSE 8000
# Migrate, then serve. Settings come from the environment (see backend/.env.example).
# PORT: hosts like Render set it; 8000 otherwise (docker-compose.prod.yml). --proxy-headers: behind a proxy.
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
