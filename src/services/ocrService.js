import { extractFromCoordinates, extractFields } from '../utils/parser.js';
import { encodeOcrCanvas } from './optimize-document-image.js';
import { showToast } from '../ui/toastManager.js';

const OCR_TIMEOUT_MS = 60000;

export async function runOCR(sourceCanvas) {
    try {
        // Canvas üzerinden Blob oluştur (Base64'ten %33 daha ufak payload)
        // Azure JPEG formatını sorunsuz desteklediği için image/jpeg kullanıyoruz
        const blob = await encodeOcrCanvas(sourceCanvas);
        
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);
        let response;
        try {
            response = await fetch('/api/ocr', {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: blob,
                signal: controller.signal
            });
        } finally {
            clearTimeout(timeout);
        }

        if (!response.ok) {
            const reason = response.status === 503 ? (await response.json().catch(() => null))?.error?.message : '';
            if (reason) throw new Error(reason);
            throw new Error(response.status === 500 ? 'Sunucu ayarları eksik veya tüm servisler başarısız oldu.' : `Sunucu Hatası: ${response.status}`);
        }
        const data = await response.json();

        if (!data || !data.responses || !data.responses[0]?.textAnnotations || data.responses[0].textAnnotations.length === 0) {
            throw new Error('Görselde okunabilir bir metin bulunamadı. Lütfen daha net bir fotoğraf çekin.');
        }

        const annotations = data.responses[0].textAnnotations;
        const serverText = annotations[0].description;
        
        const serverWords = annotations.slice(1).map(ann => ({
            text: ann.description,
            bbox: {
                x0: ann.boundingPoly.vertices[0].x,
                y0: ann.boundingPoly.vertices[0].y,
                x1: ann.boundingPoly.vertices[2].x,
                y1: ann.boundingPoly.vertices[2].y
            },
            confidence: 1.0
        }));

        const extractedData = {};
        extractFromCoordinates(serverWords, extractedData);
        const fallbackExtracted = extractFields(serverText);

        ['basvuruNo', 'soyadi', 'adi', 'uyrugu', 'dogumTarihi', 'pasaportNo'].forEach(key => {
            if (!extractedData[key] && fallbackExtracted[key]) {
                extractedData[key] = fallbackExtracted[key];
            }
        });

        return { ...extractedData, _rawText: serverText };

    } catch (error) {
        if (error.name === 'AbortError' || error.message === 'Aborted') {
            console.log('OCR İptal Edildi');
            throw error;
        }

        console.error('OCR Hatası:', error);
        
        let msg = error.message || 'Okuma sırasında bir hata oluştu.';
        if (msg.includes('Failed to fetch') || msg.includes('Load failed')) {
            msg = 'İnternet bağlantınızı kontrol edip tekrar deneyin.';
        }
        
        msg = msg.length > 150 ? msg.substring(0, 147) + "..." : msg;
        showToast(msg, 'error');
        throw error;
    }
}
