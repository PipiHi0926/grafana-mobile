# Optional. Use your company base image: --build-arg BASE_IMAGE=registry.company/python:3.12
ARG BASE_IMAGE=python:3.12-slim
FROM ${BASE_IMAGE}
WORKDIR /srv
# Behind a company mirror: docker compose build --build-arg PIP_INDEX_URL=https://mirror/simple
ARG PIP_INDEX_URL=https://pypi.org/simple
COPY requirements*.txt ./
# Remove the second file if Oracle is not read directly
RUN pip install --no-cache-dir -r requirements.txt -r requirements-oracle.txt
COPY app ./app
COPY connectors ./connectors
RUN useradd -u 10001 fabline && mkdir /data && chown fabline /data
USER fabline
ENV FABLINE_DATA=/data PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8080
HEALTHCHECK CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8080/healthz', timeout=3)"
CMD ["python", "-m", "app"]
