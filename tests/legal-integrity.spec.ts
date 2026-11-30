import { test, expect } from '@playwright/test';

test.describe('legal-integrity API contract', () => {
  test('search fails closed until a verified primary-source corpus is connected', async ({ request }) => {
    const response = await request.post('/api/search', { data: { query: 'Masdar Hossain' } });
    expect(response.status()).toBe(503);
    const body = await response.json();
    expect(body.error).toBe('LEGAL_SEARCH_UNAVAILABLE');
    expect(body.resultStatus).toBe('NOT_PRODUCED');
    expect(body.corpusStatus).toBe('NO_VERIFIED_PRIMARY_SOURCE_CORPUS');
    expect(body.requiresHumanReview).toBe(true);
    expect(body.results).toBeUndefined();
  });
  test('search rejects oversized query strings before any corpus processing', async ({ request }) => {
    const response = await request.post('/api/search', { data: { query: 'x'.repeat(513) } });
    expect(response.status()).toBe(413);
    expect((await response.json()).error).toBe('SEARCH_QUERY_TOO_LARGE');
  });
  test('citation resolver never treats an unverified citation as resolved', async ({ request }) => {
    const response = await request.post('/api/resolve-citation', { data: { citation: '999 DLR (AD) 999' } });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.resolved).toBe(false);
    expect(body.verificationStatus).toBe('UNVERIFIED');
    expect(body.sourceStatus).toBe('NO_AUTHORITATIVE_SOURCE_CHECKED');
    expect(body.requiresHumanReview).toBe(true);
    expect(body.caseTitle).toBeUndefined();
    expect(body.judges).toBeUndefined();
    expect(body.summary).toBeUndefined();
  });

  test('configured model key cannot enable unverified legal conclusions', async ({ request }) => {
    const response = await request.post('/api/analyze', { data: { facts: 'A test fact pattern with no legal source attached.' } });
    expect(response.status()).toBe(503);
    const body = await response.json();
    expect(body.error).toBe('LEGAL_ANALYSIS_UNAVAILABLE');
    expect(body.resultStatus).toBe('NOT_PRODUCED');
    expect(body.reason).toBe('VERIFIED_SOURCE_CORPUS_AND_VALIDATED_REASONING_ENGINE_REQUIRED');
    expect(body.conclusionText).toBeUndefined();
    expect(body.applicableRules).toBeUndefined();
    expect(body.requiresHumanReview).toBe(true);
    expect(body.citationsVerified).toBeUndefined();
  });

  test('document analysis returns unavailable without invented case metadata', async ({ request }) => {
    const response = await request.post('/api/analyze-document', { data: { text: 'A sample judgment text.' } });
    expect(response.status()).toBe(503);
    const body = await response.json();
    expect(body.error).toBe('DOCUMENT_ANALYSIS_UNAVAILABLE');
    expect(body.resultStatus).toBe('NOT_PRODUCED');
    expect(body.reason).toBe('EVIDENCE_SPAN_VALIDATION_NOT_IMPLEMENTED');
    expect(body.requiresHumanReview).toBe(true);
    expect(body.title).toBeUndefined();
    expect(body.citation).toBeUndefined();
    expect(body.judges).toBeUndefined();
    expect(body.judgesOrOfficers).toBeUndefined();
    expect(body.precedentsCited).toBeUndefined();
    expect(body.holding).toBeUndefined();
  });

  test('simulated ingestion remains disabled', async ({ request }) => {
    const response = await request.post('/api/ingest', { data: { fileName: 'fake.pdf' } });
    expect(response.status()).toBe(501);
    const body = await response.json();
    expect(body.error).toBe('INGESTION_NOT_IMPLEMENTED');
    expect(body.resultStatus).toBe('NOT_PRODUCED');
  });

  test('raw text extraction records a hash but never authenticates the document', async ({ request }) => {
    const source = 'Section 1 — illustrative text\n\nSecond paragraph.';
    const response = await request.post('/api/extract-text', {
      data: { fileBase64: Buffer.from(source, 'utf8').toString('base64'), fileName: '../unsafe-name.txt', fileType: 'txt' }
    });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.resultStatus).toBe('RAW_TEXT_EXTRACTED_NOT_AUTHENTICATED');
    expect(body.text).toBe(source);
    expect(body.metadata.fileName).toBe('unsafe-name.txt');
    expect(body.metadata.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(body.metadata.sourceVerificationStatus).toBe('NOT_PERFORMED');
    expect(body.metadata.extractionStatus).toBe('RAW_TEXT_EXTRACTED_NOT_AUTHENTICATED');
    expect(body.metadata.warnings.join(' ')).toMatch(/does not prove document authenticity/i);
  });

  test('raw extraction rejects malformed base64 and mismatched file signatures', async ({ request }) => {
    const malformed = await request.post('/api/extract-text', { data: { fileBase64: '%%%not-base64%%%', fileType: 'txt' } });
    const mismatchedPdf = await request.post('/api/extract-text', {
      data: { fileBase64: Buffer.from('not a PDF').toString('base64'), fileType: 'pdf' }
    });
    const unsupported = await request.post('/api/extract-text', {
      data: { fileBase64: Buffer.from('data').toString('base64'), fileType: 'exe' }
    });
    expect(malformed.status()).toBe(400);
    expect((await malformed.json()).error).toBe('INVALID_BASE64');
    expect(mismatchedPdf.status()).toBe(415);
    expect((await mismatchedPdf.json()).error).toBe('PDF_SIGNATURE_MISMATCH');
    expect(unsupported.status()).toBe(415);
    expect((await unsupported.json()).error).toBe('UNSUPPORTED_DOCUMENT_TYPE');
  });

  test('required request fields are validated', async ({ request }) => {
    const citation = await request.post('/api/resolve-citation', { data: {} });
    const analysis = await request.post('/api/analyze', { data: {} });
    const document = await request.post('/api/analyze-document', { data: {} });
    const mixedDocument = await request.post('/api/analyze-document', { data: { text: 'Document A', pdfBase64: 'JVBERi0x' } });
    expect(citation.status()).toBe(400);
    expect(analysis.status()).toBe(400);
    expect(document.status()).toBe(400);
    expect(mixedDocument.status()).toBe(400);
    expect((await mixedDocument.json()).error).toBe('MIXED_DOCUMENT_INPUTS_NOT_ALLOWED');
  });
});

test.describe('document intake UI safety states', () => {
  test('does not let client-side source metadata turn demo records into legal search results', async ({ page }) => {
    await page.goto('/');
    const search = page.getByPlaceholder(/Search by legal concepts/);
    await search.fill('Masdar Hossain');
    await expect(page.getByText(/No verified primary-source records match/i)).toBeVisible();
    await expect(page.getByTestId('legal-search-results').getByText('Secretary, Ministry of Finance vs Masdar Hossain')).toHaveCount(0);
    await expect(page.getByText('Secretary, Ministry of Finance vs Masdar Hossain')).toBeVisible();
    await expect(page.getByText('UNVERIFIED DEMO — NOT LEGAL AUTHORITY').first()).toBeVisible();
  });

  test('discloses unverified seed corpus and excludes it from legal search', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('alert', { name: 'Legal source integrity warning' })).toContainText('UNVERIFIED DEMONSTRATION CORPUS');
    await expect(page.getByText('UNVERIFIED SEED DATA').first()).toBeVisible();
    await expect(page.getByText('Demo case summary — not source-verified')).toBeVisible();
    await expect(page.getByText('NOT AUTHENTICATED · NOT COUNSEL-APPROVED')).toBeVisible();
    await expect(page.getByText('Westlaw + SCC Online + DLR equivalent.')).toHaveCount(0);
  });
  test('shows unavailable state and does not display a case record', async ({ page }) => {
    await page.goto('/');
    const caseCardsBefore = await page.locator('button').filter({ hasText: /Mst\. Nayab vs State|Secretary, Ministry of Finance vs Masdar Hossain|BLAST vs State|National River Protection Commission/ }).count();
    await page.getByRole('button', { name: 'Decompose Judgment' }).click();
    await page.getByPlaceholder('Paste complete judgments, citations, or case summaries here...').fill('Test source text');
    await page.getByRole('button', { name: 'Execute Decomposition' }).click();
    await expect(page.getByText('Decomposition Error')).toBeVisible();
    await expect(page.getByText(/Document interpretation is disabled/i)).toBeVisible();
    await expect(page.getByText(/case record was created/i)).toHaveCount(0);
    const caseCardsAfter = await page.locator('button').filter({ hasText: /Mst\. Nayab vs State|Secretary, Ministry of Finance vs Masdar Hossain|BLAST vs State|National River Protection Commission/ }).count();
    expect(caseCardsAfter).toBe(caseCardsBefore);
  });

  test('discards a late extraction response after the user changes the submitted document', async ({ page }) => {
    await page.route('**/api/analyze-document', async route => {
      await new Promise(resolve => setTimeout(resolve, 300));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ resultStatus: 'AI_EXTRACTION_CANDIDATE_NOT_AUTHENTICATED', title: 'Stale candidate' })
      });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Decompose Judgment' }).click();
    const input = page.getByPlaceholder('Paste complete judgments, citations, or case summaries here...');
    await input.fill('Original document');
    await page.getByRole('button', { name: 'Execute Decomposition' }).click();
    await input.fill('Replacement document');
    await expect(page.getByText('Stale candidate')).toHaveCount(0);
    await expect(page.getByText(/AI extraction candidate was produced/i)).toHaveCount(0);
  });

  test('rejects files larger than the documented upload limit before reading them', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Decompose Judgment' }).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'oversized.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.alloc(7 * 1024 * 1024 + 1)
    });
    await expect(page.getByText(/File exceeds the 7 MiB upload limit/i)).toBeVisible();
  });

  test('labels model extraction as unauthenticated and keeps it out of case database', async ({ page }) => {
    await page.route('**/api/analyze-document', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          resultStatus: 'AI_EXTRACTION_CANDIDATE_NOT_AUTHENTICATED',
          title: 'Model-suggested title',
          citation: '1 DLR 1',
          requiresHumanReview: true
        })
      });
    });
    await page.goto('/');
    const caseCardsBefore = await page.locator('button').filter({ hasText: /Mst\. Nayab vs State|Secretary, Ministry of Finance vs Masdar Hossain|BLAST vs State|National River Protection Commission/ }).count();
    await page.getByRole('button', { name: 'Decompose Judgment' }).click();
    await page.getByPlaceholder('Paste complete judgments, citations, or case summaries here...').fill('Unverified source text');
    await page.getByRole('button', { name: 'Execute Decomposition' }).click();
    await expect(page.getByText(/not an authenticated judgment or verified case record/i)).toBeVisible();
    await expect(page.getByText(/has not been added to the case database/i)).toBeVisible();
    await expect(page.getByText('Model-suggested title')).toHaveCount(0);
    const caseCardsAfter = await page.locator('button').filter({ hasText: /Mst\. Nayab vs State|Secretary, Ministry of Finance vs Masdar Hossain|BLAST vs State|National River Protection Commission/ }).count();
    expect(caseCardsAfter).toBe(caseCardsBefore);
  });
});
