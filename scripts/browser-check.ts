import { loadConfig } from '../src/lib/config';
import { createBrowserFetcher } from '../src/lib/browser';

const url = process.argv[2];
if (!url) {
  console.error('usage: npm run browser:check -- <https-url>');
  process.exit(2);
}

async function main(): Promise<void> {
  const config = loadConfig({ requireDatabase: false });
  const browser = createBrowserFetcher(config);
  try {
    const result = await browser.get(url!);
    const title = /<title[^>]*>(.*?)<\/title>/is.exec(result.html)?.[1]?.trim() ?? '';
    console.log(
      JSON.stringify(
        {
          backend: config.browserBackend,
          status: result.status,
          finalUrl: result.finalUrl,
          bytes: result.html.length,
          title,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close?.();
  }
}

void main();
