require('dotenv').config();
const express = require('express');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({ 
    storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
    fileFilter: (req, file, cb) => {
        const allowed = ['.pdf', '.txt', '.csv'];
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowed.includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error('Only PDF, TXT, and CSV files are supported'));
        }
    }
});

app.use(express.static('public'));
app.use(express.json());

// Extract text from uploaded file
async function extractText(file) {
    const ext = path.extname(file.originalname).toLowerCase();
    
    if (ext === '.pdf') {
        const data = await pdfParse(file.buffer);
        return data.text;
    } else {
        return file.buffer.toString('utf-8');
    }
}

// Call Anthropic API for structured extraction
async function analyzeWithAI(text, extractionType) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    
    if (!apiKey) {
        throw new Error('ANTHROPIC_API_KEY not configured');
    }

    const prompts = {
        'invoice': `Extract all structured data from this invoice/receipt. Return a JSON object with these fields (use null for missing fields):
{
  "vendor": "company name",
  "invoice_number": "number",
  "date": "date",
  "due_date": "due date",
  "line_items": [{"description": "item", "quantity": number, "unit_price": number, "total": number}],
  "subtotal": number,
  "tax": number,
  "total": number,
  "payment_terms": "terms",
  "notes": "any additional notes"
}`,
        'resume': `Extract all structured data from this resume/CV. Return a JSON object with:
{
  "name": "full name",
  "email": "email",
  "phone": "phone",
  "location": "city/state",
  "summary": "brief summary",
  "experience": [{"company": "name", "title": "role", "dates": "period", "highlights": ["key points"]}],
  "education": [{"institution": "name", "degree": "degree", "dates": "period"}],
  "skills": ["skill1", "skill2"]
}`,
        'contract': `Extract all key terms from this contract/agreement. Return a JSON object with:
{
  "parties": ["party1", "party2"],
  "effective_date": "date",
  "termination_date": "date",
  "type": "contract type",
  "key_terms": ["term1", "term2"],
  "payment_terms": "description",
  "total_value": "amount if stated",
  "obligations": [{"party": "who", "obligation": "what"}],
  "special_clauses": ["clause1"]
}`,
        'general': `Analyze this document and extract all structured data. Identify what type of document it is and return a JSON object with:
{
  "document_type": "detected type",
  "summary": "brief summary",
  "key_data": {"field": "value pairs for all important data"},
  "entities": ["people, companies, dates, amounts mentioned"],
  "action_items": ["any action items or deadlines found"]
}`
    };

    const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 4096,
            messages: [{
                role: 'user',
                content: `${prompts[extractionType] || prompts['general']}\n\nDocument text:\n\n${text.substring(0, 15000)}`
            }],
            system: 'You are a precise document data extraction system. Always respond with valid JSON only. No markdown, no explanation — just the JSON object.'
        })
    });

    if (!response.ok) {
        const err = await response.text();
        throw new Error(`API error: ${response.status} - ${err}`);
    }

    const data = await response.json();
    const content = data.content[0].text;
    
    // Try to parse as JSON, handle if wrapped in markdown
    let parsed;
    try {
        parsed = JSON.parse(content);
    } catch {
        const match = content.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (match) {
            parsed = JSON.parse(match[1]);
        } else {
            parsed = { raw_response: content };
        }
    }
    
    return parsed;
}

// API endpoint
app.post('/api/extract', upload.single('document'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const extractionType = req.body.type || 'general';
        
        // Extract text
        const text = await extractText(req.file);
        
        if (!text || text.trim().length === 0) {
            return res.status(400).json({ error: 'Could not extract text from document' });
        }

        // Analyze with AI
        const result = await analyzeWithAI(text, extractionType);

        res.json({
            success: true,
            filename: req.file.originalname,
            filesize: req.file.size,
            extraction_type: extractionType,
            raw_text_length: text.length,
            data: result
        });

    } catch (error) {
        console.error('Extraction error:', error);
        res.status(500).json({ error: error.message });
    }
});

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'Aivix DocExtract' });
});

app.listen(PORT, () => {
    console.log(`🦊 Aivix DocExtract running on http://localhost:${PORT}`);
});
