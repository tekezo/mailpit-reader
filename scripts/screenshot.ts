import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startDemoServer } from './demo/server.ts';
import { optimizeImage, requirePngquant } from './optimize-image.ts';

await requirePngquant();
const server = await startDemoServer();
try {
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({
            viewport: { width: 1161, height: 1148 },
            deviceScaleFactor: 2,
            colorScheme: 'light',
            locale: 'en-US',
            timezoneId: 'UTC',
            reducedMotion: 'reduce',
        });
        // A fresh context and origin allowlist keep screenshots independent of real mail.
        await context.route('**/*', (route) =>
            new URL(route.request().url()).origin === new URL(server.url).origin
                ? route.continue()
                : route.abort(),
        );
        await context.addInitScript((mailpitUrl) => {
            localStorage.setItem('mailpit-reader.mailpit-url', mailpitUrl);
        }, server.url + 'mailpit/');
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('response', (response) => {
            if (response.status() >= 400) {
                errors.push(`HTTP ${response.status()}: ${response.url()}`);
            }
        });
        await page.goto(server.url);
        await page.locator('.message-preview').first().waitFor();
        for (const preview of await page.locator('.message-preview').all()) {
            await preview.scrollIntoViewIfNeeded();
            await page.waitForFunction(
                (element) => !element.textContent?.includes('Loading preview'),
                await preview.elementHandle(),
            );
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        const output = new URL('../docs/screenshots/', import.meta.url);
        await mkdir(output, { recursive: true });
        async function capture(filename: string) {
            if (
                await page
                    .getByText('Could not load preview.', { exact: false })
                    .count()
            ) {
                throw new Error('A demo preview failed to load');
            }
            // Capture at native 2x density: 1161×1148 CSS pixels → 2322×2296 pixels.
            await page.screenshot({
                path: fileURLToPath(new URL(filename, output)),
                animations: 'disabled',
                scale: 'device',
            });
        }
        await capture('inbox.png');
        const alice = page
            .getByRole('button', {
                name: 'Actions for alice@example.test',
                exact: true,
            })
            .first();
        await alice.click();
        await page
            .getByRole('button', {
                name: 'View as alice@example.test',
                exact: true,
            })
            .click();
        await page.locator('#recipient-view').waitFor({ state: 'visible' });
        await page.waitForFunction(() =>
            [...document.querySelectorAll('.message-preview')].every(
                (node) => !node.textContent?.includes('Loading preview'),
            ),
        );
        await page.evaluate(() => window.scrollTo(0, 0));
        await capture('view-as.png');
        if (errors.length) {
            throw new Error(errors.join('\n'));
        }
        for (const name of ['inbox.png', 'view-as.png']) {
            const file = fileURLToPath(new URL(name, output));
            const { before, after } = await optimizeImage(file);
            console.log(`${name}: ${before} → ${after} bytes`);
        }
        console.log('Saved optimized screenshots (fictional demo data only).');
    } finally {
        await browser.close();
    }
} finally {
    await server.close();
}
