export const apiDocsHtml = (openapiJson: string): string => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Aurboda Health API Documentation</title>
  <style>
    body { margin: 0; padding: 0; }
  </style>
</head>
<body>
  <script id="api-reference" type="application/json">
${openapiJson}
  </script>
  <script src="/apispec/scalar.js"></script>
</body>
</html>
`
