/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import { createHash } from 'node:crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pdf = require('pdf-parse');
const mammoth = require('mammoth');

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '10mb' }));

// Legal reasoning and document interpretation are deliberately disabled until
// authoritative source provenance, evidence-span validation, temporal law checks,
// and human-review controls exist. A language model cannot satisfy those controls.
// API Routes

// 1. Hybrid Search Route
// Search is deliberately unavailable until an authoritative, provenance-backed corpus is connected.
app.post('/api/search', (req, res) => {
  const { query } = req.body;
  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: 'Query string is required' });
  }
  if (query.length > 512) return res.status(413).json({ error: 'SEARCH_QUERY_TOO_LARGE', maxLength: 512 });
  return res.status(503).json({
    error: 'LEGAL_SEARCH_UNAVAILABLE',
    resultStatus: 'NOT_PRODUCED',
    corpusStatus: 'NO_VERIFIED_PRIMARY_SOURCE_CORPUS',
    sourceVerificationStatus: 'NOT_CHECKED',
    message: 'Seed fixtures and model-generated text are not searchable as legal authority. No verified primary-source corpus is connected.',
    requiresHumanReview: true
  });
});

// 2. Citation Resolver Route
// A citation string or model-generated answer is not authoritative proof of a reported case.
app.post('/api/resolve-citation', (req, res) => {
  const { citation } = req.body;
  if (typeof citation !== 'string' || !citation.trim()) return res.status(400).json({ error: 'Citation string is required' });
  return res.status(200).json({
    citation: citation.trim(), resolved: false, verificationStatus: 'UNVERIFIED',
    sourceStatus: 'NO_AUTHORITATIVE_SOURCE_CHECKED',
    error: 'No authoritative report or court source was checked; case metadata and holdings are not asserted.',
    requiresHumanReview: true
  });
});

// Legal analysis is fail-closed. Do not emit model-generated legal conclusions,
// rule applications, citations, or confidence scores without a verified source corpus
// and a separately validated reasoning engine.
app.post('/api/analyze', (req, res) => {
  const { facts } = req.body;
  if (typeof facts !== 'string' || !facts.trim()) {
    return res.status(400).json({ error: 'Case facts are required' });
  }
  return res.status(503).json({
    error: 'LEGAL_ANALYSIS_UNAVAILABLE',
    resultStatus: 'NOT_PRODUCED',
    reason: 'VERIFIED_SOURCE_CORPUS_AND_VALIDATED_REASONING_ENGINE_REQUIRED',
    message: 'Legal analysis is disabled. No AI-generated legal conclusion, applicable rule, citation, or confidence score is returned.',
    requiresHumanReview: true
  });
});

// Raw document extraction only. This endpoint does not authenticate a document,
// validate a judgment, or establish that extracted text is complete or accurate.
app.post('/api/extract-text', async (req, res) => {
  const { fileBase64, fileName, fileType } = req.body;
  if (typeof fileBase64 !== 'string' || !fileBase64.trim()) {
    return res.status(400).json({ error: 'FILE_BASE64_REQUIRED' });
  }
  if (!['pdf', 'docx', 'txt'].includes(fileType)) {
    return res.status(415).json({ error: 'UNSUPPORTED_DOCUMENT_TYPE', allowedTypes: ['pdf', 'docx', 'txt'] });
  }
  if (fileBase64.length > 9800000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(fileBase64)) {
    return res.status(fileBase64.length > 9800000 ? 413 : 400).json({
      error: fileBase64.length > 9800000 ? 'DOCUMENT_TOO_LARGE' : 'INVALID_BASE64'
    });
  }

  const buffer = Buffer.from(fileBase64, 'base64');
  if (buffer.length === 0) return res.status(400).json({ error: 'EMPTY_DOCUMENT' });
  if (buffer.length > 7 * 1024 * 1024) return res.status(413).json({ error: 'DOCUMENT_TOO_LARGE', maxBytes: 7340032 });

  if (fileType === 'pdf' && buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    return res.status(415).json({ error: 'PDF_SIGNATURE_MISMATCH' });
  }
  if (fileType === 'docx' && !(buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04)) {
    return res.status(415).json({ error: 'DOCX_SIGNATURE_MISMATCH' });
  }

  const safeFileName = typeof fileName === 'string'
    ? path.basename(fileName).replace(/[\\r\\n\\0]/g, '').slice(0, 180)
    : 'unnamed_document';
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  let extractedText = '';
  const metadata: Record<string, any> = {
    fileName: safeFileName,
    fileSize: `${(buffer.length / (1024 * 1024)).toFixed(2)} MB`,
    sha256,
    extractionStatus: 'RAW_TEXT_EXTRACTED_NOT_AUTHENTICATED',
    sourceVerificationStatus: 'NOT_PERFORMED',
    extractionMethod: fileType === 'pdf' ? 'PDF_PARSE' : fileType === 'docx' ? 'MAMMOTH_RAW_TEXT' : 'UTF8_TEXT',
    wordCount: 0,
    charCount: 0,
    pageCount: null,
    paragraphCount: 0,
    extractedAt: new Date().toISOString(),
    warnings: ['Extraction may omit, misread, or reorder content. It does not prove document authenticity, completeness, legal status, or source identity.']
  };

  try {
    if (fileType === 'pdf') {
      const data = await pdf(buffer);
      extractedText = data.text || '';
      metadata.pageCount = data.numpages || null;
    } else if (fileType === 'docx') {
      const result = await mammoth.extractRawText({ buffer });
      extractedText = result.value || '';
      metadata.pageCount = null;
      if (result.messages?.length) metadata.warnings.push(...result.messages.map((m: any) => String(m.message)));
    } else {
      extractedText = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      metadata.pageCount = null;
    }

    const cleanText = extractedText.trim();
    metadata.wordCount = cleanText ? cleanText.split(/\\s+/).length : 0;
    metadata.charCount = extractedText.length;
    metadata.paragraphCount = extractedText.split(/\\n\\s*\\n/).filter(p => p.trim().length > 0).length;

    return res.json({ success: true, resultStatus: 'RAW_TEXT_EXTRACTED_NOT_AUTHENTICATED', text: extractedText, metadata });
  } catch (err: any) {
    console.error('File text extraction failed:', err);
    return res.status(422).json({
      error: 'DOCUMENT_EXTRACTION_FAILED',
      resultStatus: 'NOT_PRODUCED',
      message: 'The file could not be safely decoded. No legal interpretation or authentication was performed.'
    });
  }
});

// Document interpretation is disabled until extracted statements can be tied to
// deterministic page/line evidence spans and independently reviewed. Raw text
// extraction remains available through /api/extract-text; it is not authentication.
app.post('/api/analyze-document', (req, res) => {
  const { text, pdfBase64 } = req.body;
  if ((!text || typeof text !== 'string' || !text.trim()) && (!pdfBase64 || typeof pdfBase64 !== 'string')) {
    return res.status(400).json({ error: 'Either non-empty document text or PDF base64 is required.' });
  }
  if (typeof text === 'string' && text.trim() && typeof pdfBase64 === 'string' && pdfBase64.length > 0) {
    return res.status(400).json({
      error: 'MIXED_DOCUMENT_INPUTS_NOT_ALLOWED',
      message: 'Submit one document per request so source identity cannot be conflated.'
    });
  }
  if (typeof pdfBase64 === 'string' && pdfBase64.length > 9800000) {
    return res.status(413).json({ error: 'DOCUMENT_TOO_LARGE', maxDecodedBytes: 7340032 });
  }
  return res.status(503).json({
    error: 'DOCUMENT_ANALYSIS_UNAVAILABLE',
    resultStatus: 'NOT_PRODUCED',
    reason: 'EVIDENCE_SPAN_VALIDATION_NOT_IMPLEMENTED',
    message: 'Document interpretation is disabled. Raw extraction does not authenticate a document, and no case identity, judicial metadata, holding, or procedural history is inferred.',
    requiresHumanReview: true
  });
});

// 4. Ingestion is disabled until genuine file processing and provenance controls exist.
app.post('/api/ingest', (_req, res) => res.status(501).json({
  error: 'INGESTION_NOT_IMPLEMENTED', resultStatus: 'NOT_PRODUCED',
  message: 'The former endpoint returned simulated OCR, synthetic file hashes and fabricated scan metrics. It is disabled until real processing is implemented.'
}));

// Convert oversized JSON requests into a stable API response rather than an HTML error page.
app.use((error: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'REQUEST_BODY_TOO_LARGE', maxBytes: 10 * 1024 * 1024 });
  }
  return next(error);
});

// Serve Frontend
// Serve Frontend

// Vite dev server configuration for dev, and static file server for production
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`HAYAT Server active on http://0.0.0.0:${PORT}`);
  });
}

startServer();
