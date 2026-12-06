# Microstock for Pinterest

A Chrome Manifest V3 extension that scans supported microstock pages, lets you review and edit asset metadata, and exports a Pinterest-ready CSV.

The extension runs locally in the browser. It does not require a backend service or access to your microstock account credentials.

## What it does

- Scans portfolio, listing, search, and public asset pages from supported sources.
- Normalizes titles, descriptions, keywords, media URLs, contributor details, and source links.
- Lets you select assets and edit Pinterest metadata before export.
- Tracks previous exports locally to help prevent duplicate Pins on the same board.
- Produces UTF-8 CSV files for Pinterest Business bulk import.
- Stores settings and scan results in `chrome.storage.local`.

## Supported sources

| Source | Status | Supported pages | Notes |
| --- | --- | --- | --- |
| Adobe Stock | Stable | Contributor portfolios, search results, public asset pages | Uses high-resolution public previews when available. |
| Dreamstime | Stable | Contributor portfolios, listings, public asset pages | Uses JSON-LD with a DOM fallback. |
| Shutterstock | Beta | Contributor galleries, search results, public asset pages | Scans up to 100 assets per page. |
| 123RF | Beta | Contributor profiles, galleries, public asset pages | Uses structured data and a DOM fallback. |
| Depositphotos | Beta | Contributor portfolios, search results, public asset pages | Extracts stable numeric asset IDs. |
| Freepik | Experimental | Author pages, search results, public asset pages | Some previews may require manual review. |
| Vecteezy | Experimental | Member profiles, listings, public asset pages | Reads JSON-LD and Next.js page data. |
| Canva | Beta | Creator profiles, template listings, public asset pages | Supports creator templates and public element links. |

Source websites can change their markup without notice. Beta and experimental adapters may need updates when that happens.

## Install from source

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome, Edge, Brave, or another Chromium browser.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the repository root, which contains `manifest.json`.
6. Pin the extension or open it from the browser toolbar.

No build step or runtime dependency installation is required.

## Usage

1. Open a supported portfolio, listing, search, or public asset page.
2. Open **Microstock for Pinterest** and click **Scan current page**.
3. Review the detected assets and deselect anything you do not want to export.
4. Optionally change **Urutkan** to reorder the review list. The CSV follows the order you see.
5. Open **Details** or **Edit** to review the destination, title, description, and keywords.
6. Enter the destination Pinterest board. Use `/` to include a board section, for example `Illustration / Botanical`.
7. Click **Save selection**, then **Create CSV**.
8. Download the file and upload it from Pinterest Business under **Settings > Import content**.

### Sorting by File ID

Each microstock site assigns every asset a sequential **File ID**, shown in the review list as `#2147931158`. The **Urutkan** control offers three orders:

| Option | Result |
| --- | --- |
| Urutan halaman | The order the assets appear on the source page. This is the default. |
| File ID terbesar | Largest ID first, which reads as newest first because these IDs increase over time. |
| File ID terkecil | Smallest ID first. |

The chosen order applies to the review list and to the generated CSV, so the file matches what you reviewed. Selection is unaffected: assets you deselect stay deselected when you change the order. The setting is per session and resets to **Urutan halaman** after the next scan.

Sorting needs a numeric ID. Canva assigns alphanumeric IDs, so both ID options are disabled there and the control explains why. This is not a limitation of the adapter: Canva's own listing markup only carries an ID for the first few items, and several other sites publish no sortable identifier on listing pages at all.

### Adobe Stock contributor links

For Adobe Stock, the extension tries to detect the contributor ID and username from the current page. You can also expand **Adobe contributor link** during review and enter them manually.

When contributor information is available, the exported destination uses this format:

```text
https://stock.adobe.com/{locale}/contributor/{contributorId}/{username}?asset_id={assetId}
```

If contributor information is unavailable, the original public Adobe Stock asset URL is preserved. The extension never redirects an asset to a hard-coded contributor account.

## CSV output

The generated file contains the standard Pinterest bulk-import columns:

```text
Title, Media URL, Pinterest board, Thumbnail, Description, Link, Publish date, Keywords
```

- Titles are limited to 100 characters.
- Descriptions are limited to 500 characters.
- Blocked assets and assets without a usable media URL are excluded.
- Adobe destination links use the configured contributor profile when available.
- The current export limit is 200 image or video rows per Pinterest upload.

Public preview URLs are controlled by their source websites. A preview may expire, contain a watermark, or reject remote access. Always review the generated CSV before uploading it.

## Permissions and privacy

| Permission | Purpose |
| --- | --- |
| `activeTab` and `tabs` | Identify and scan the supported page currently open in the active tab. |
| `storage` | Save settings, selected assets, and local export history. |
| `sidePanel` | Display the extension workspace in Chromium's side panel. |
| Source host permissions | Read public metadata from supported microstock pages. |

Data used by the CSV workflow remains in the browser's local extension storage. Use this project only for assets you own or have permission to promote.

## Development

Requirements:

- Node.js 18 or newer for tests.
- A Chromium browser for manual extension testing.

Run the automated checks:

```bash
npm test
npm run check
```

The project uses plain JavaScript, HTML, and CSS. There is no bundler or generated build directory.

## Project structure

```text
background/   Background and Pinterest integration helpers
content/      Content-script entry point and Adobe scanner
icons/        Extension icons
popup/        Popup and side-panel interface
sources/      Source adapters and the normalized asset contract
tests/        Node.js tests and HTML fixtures
utils/        CSV, storage, retry, logging, and validation helpers
manifest.json Chrome Manifest V3 configuration
```

## Contributing

Bug reports and focused pull requests are welcome. When updating a source adapter, include or update a fixture and cover the changed parsing behavior with a test.
