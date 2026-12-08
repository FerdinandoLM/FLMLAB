# FLMLAB

Portale di strumenti web di [FerdinandoLM](https://github.com/FerdinandoLM/).

## Struttura

- **Home pubblica (`/`)**:
  - [Estrai file P7M](./p7m/) (`PHP 8+` / `OpenSSL`) — Estrazione documenti firmati `.p7m` (CAdES), buste annidate, download multiplo/ZIP, metadati certificato firmatario ed estensione browser.
  - [Strumenti Video](./video/) (`100% client-side`) — Compressore video e Taglia video direttamente nel browser tramite WebCodecs.
- **Suite completa ([`alltools/`](./alltools/))**:
  - Include tutti gli strumenti (`p7m`, `video`, `pdf`, `immagini`, `cimaker`, `docmaker`, `codicefiscale`, `pagamenti`) condividendo le librerie comuni in [`assets/vendor/`](./assets/vendor/).
