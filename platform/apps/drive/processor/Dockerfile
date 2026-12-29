FROM debian:trixie-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends -y \
  python3-minimal python3 libreoffice-writer libreoffice-calc libreoffice-impress \
  fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core \
  poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-osd ffmpeg \
  && rm -rf /var/lib/apt/lists/* && mkdir /runner && chown 65534:65534 /runner
USER 65534:65534
ENV HOME=/runner LC_ALL=C.UTF-8 PYTHONDONTWRITEBYTECODE=1
WORKDIR /runner
COPY --chmod=0444 processor.py /runner/processor.py
EXPOSE 8080
CMD ["python3", "-I", "/runner/processor.py", "--container"]
