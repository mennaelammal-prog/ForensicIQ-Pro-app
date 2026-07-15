import { jsxRenderer } from 'hono/jsx-renderer'

export const renderer = jsxRenderer(({ children }) => {
  return (
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>ForensicIQ Pro v5.0 — Autonomous Agent Edition</title>
        <link rel="icon" type="image/svg+xml" href="/static/favicon.svg" />
        <meta
          name="description"
          content="Autonomous multi-agent forensic financial investigation platform: Planner-Executor-Critic reflexion loop, Beneish/Altman/Benford analysis, corroboration engine, human escalation."
        />

        {/* Tailwind CSS */}
        <script src="https://cdn.tailwindcss.com"></script>
        {/* Font Awesome icons */}
        <link
          href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css"
          rel="stylesheet"
        />
        {/* Chart.js for financial trend charts */}
        <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
        {/* SheetJS for CSV/XLSX parsing (client-side file import) */}
        <script src="https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js"></script>
        {/* dayjs for lightweight date handling */}
        <script src="https://cdn.jsdelivr.net/npm/dayjs@1.11.10/dayjs.min.js"></script>

        <link href="/static/style.css" rel="stylesheet" />
      </head>
      <body class="bg-slate-950 text-slate-100 min-h-screen antialiased">
        {children}

        {/* Application scripts — order matters (data models → tools → agents → app) */}
        <script src="/static/lib/models.js"></script>
        <script src="/static/lib/tools.js"></script>
        <script src="/static/lib/agents.js"></script>
        <script src="/static/lib/fileImport.js"></script>
        <script src="/static/lib/ui.js"></script>
        <script src="/static/app.js"></script>
      </body>
    </html>
  )
})
