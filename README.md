# Cérebro IA

O segundo cérebro da sua empresa, pronto para o Claude Code — ferramenta da Comunidade Maestros da IA.

- Produção: https://cerebroia.maestrosdaia.com
- Site estático (Netlify), sem backend próprio: login pelo gate compartilhado (n8n), IA pela chave OpenRouter do membro (BYOK).
- `cerebro-engine.js`: motor sem DOM (leitura de PDF já extraído, .docx, .xlsx, .pptx, HTML, legendas, CSV e texto; dados sensíveis; cópias; fichamento conferido; contradições; montagem do cérebro; prova; .zip). Testes: `node tests/cerebro-ia/engine.test.cjs` no repositório do builder.
- `vendor/pdfjs/`: pdf.js 6.5.438 (Apache-2.0), servido pelo próprio site.
- `samples/clinica-bem-estar/`: documentos fictícios do exemplo (gerados por `tests/cerebro-ia/make_samples.py`).
- Fontes OFL em `fonts/` (IM Fell English, Alegreya Sans, Courier Prime).
