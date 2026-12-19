FROM python:3.13.3-slim-bookworm

ARG TORCH_VERSION=2.13.0

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    HOME=/home/agentk

RUN groupadd --gid 10001 agentk \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin agentk \
    && mkdir -p /opt/agent-k /var/lib/agent-k/sessions \
    && chown -R 10001:10001 /opt/agent-k /var/lib/agent-k /home/agentk

WORKDIR /opt/agent-k

COPY constraints.txt pyproject.toml ./
COPY src ./src

RUN python -m pip install \
        --index-url https://download.pytorch.org/whl/cpu \
        --extra-index-url https://pypi.org/simple \
        "torch==${TORCH_VERSION}" \
    && python -m pip install \
        --constraint constraints.txt \
        . "transformers==5.14.1" "pillow==12.3.0"

USER 10001:10001

EXPOSE 8011

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["python", "-c", "import json, urllib.request; response = urllib.request.urlopen('http://127.0.0.1:8011/health', timeout=3); assert response.status == 200 and json.load(response).get('status') == 'ok'"]

CMD ["python", "-m", "agent_k_api.server"]
