# Deploy

Sempre de dentro desta pasta (o netlify.toml precisa ser lido — COR-019):

    netlify deploy --dir . --site 6620fcfc-1bd6-461f-a47a-60c6d9b57cb8          # prévia
    netlify deploy --dir . --site 6620fcfc-1bd6-461f-a47a-60c6d9b57cb8 --prod   # produção

Depois: conferir a CSP servida (`curl -sI https://cerebroia.maestrosdaia.com | grep -i content-security-policy`) e o tipo do pdf.js (`curl -sI https://cerebroia.maestrosdaia.com/vendor/pdfjs/pdf.min.mjs | grep -i content-type`).
