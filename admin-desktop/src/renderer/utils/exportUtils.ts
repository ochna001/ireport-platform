import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import Papa from 'papaparse';
import { getIncidentReference } from './incidentReference';
import { decodeReportValue, reportAttributionRows, reportDate, reportDocumentRows, reportText } from './finalReportDocument';
import { getIncidentStatus } from './incidentStatus';

const formatAgency = (agency?: string) => {
  const key = String(agency || '').trim().toLowerCase();
  return !key || key === 'unknown' ? 'Agency not recorded' : ['pdrrmo', 'mdrrmo_disaster'].includes(key) ? 'MDRRMO' : reportText(key.toUpperCase());
};

// ============================================
// PDF EXPORT FOR INCIDENT REPORTS
// ============================================
export function exportIncidentsToPDF(incidents: any[], filters?: any) {
  const doc = new jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  
  // Header
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text('Incident Reports', pageWidth / 2, 15, { align: 'center' });
  
  // Filters info
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  let yPos = 25;
  
  if (filters?.agency) {
    doc.text(`Agency: ${formatAgency(filters.agency)}`, 14, yPos);
    yPos += 5;
  }
  if (filters?.status) {
    doc.text(`Status: ${filters.status}`, 14, yPos);
    yPos += 5;
  }
  if (filters?.from || filters?.to) {
    const dateRange = `Date Range: ${filters.from || 'Start'} to ${filters.to || 'Present'}`;
    doc.text(dateRange, 14, yPos);
    yPos += 5;
  }
  
  doc.text(`Generated: ${new Date().toLocaleString()}`, 14, yPos);
  yPos += 5;
  doc.text(`Total Incidents: ${incidents.length}`, 14, yPos);
  yPos += 10;
  
  // Helper function to create summary
  const createSummary = (incident: any): string => {
    const parts: string[] = [];
    
    // Add brief description (first 60 chars)
    if (incident.description) {
      const desc = incident.description.length > 60 
        ? incident.description.substring(0, 60) + '...'
        : incident.description;
      parts.push(desc);
    }
    
    // Add casualties info if available
    if (incident.casualties_category) {
      parts.push(`Casualties: ${incident.casualties_category}`);
    }
    if (incident.casualties_count && incident.casualties_count > 0) {
      parts.push(`Count: ${incident.casualties_count}`);
    }
    
    return parts.join(' | ') || 'N/A';
  };
  
  // Table
  const tableData = incidents.map(incident => [
    getIncidentReference(incident),
    formatAgency(incident.agency_type),
    incident.reporter_name || 'N/A',
    incident.location_address || 'N/A',
    incident.status,
    new Date(incident.created_at).toLocaleDateString(),
    createSummary(incident)
  ]);
  
  autoTable(doc, {
    startY: yPos,
    head: [['ID', 'Agency', 'Reporter', 'Location', 'Status', 'Date', 'Summary']],
    body: tableData,
    styles: { fontSize: 8, cellPadding: 2 },
    headStyles: { fillColor: [59, 130, 246], textColor: 255 },
    alternateRowStyles: { fillColor: [245, 245, 245] },
    columnStyles: {
      0: { cellWidth: 20 },
      1: { cellWidth: 20 },
      2: { cellWidth: 25 },
      3: { cellWidth: 35 },
      4: { cellWidth: 20 },
      5: { cellWidth: 20 },
      6: { cellWidth: 45 }
    }
  });
  
  // Footer
  const pageCount = (doc as any).internal.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.text(
      `Page ${i} of ${pageCount}`,
      pageWidth / 2,
      doc.internal.pageSize.getHeight() - 10,
      { align: 'center' }
    );
  }
  
  return doc;
}

// ============================================
// PDF EXPORT FOR FINAL REPORTS
// ============================================
export async function exportFinalReportToPDF(incident: any, finalReport: any, agencyType: string) {
  const doc = new jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const details = decodeReportValue(finalReport?.report_details) || {};
  const key = String(agencyType || '').toLowerCase();
  const agencyColors: Record<string, [number, number, number]> = {
    pnp: [220, 38, 38], bfp: [249, 115, 22], mdrrmo: [6, 182, 212], mdrrmo_disaster: [6, 182, 212],
  };
  const headerColor: [number, number, number] = agencyColors[key] || [59, 130, 246];
  const published = Boolean(finalReport?.completed_at || finalReport?.status === 'published');
  doc.setFillColor(...headerColor);
  doc.rect(0, 0, pageWidth, 35, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text(published ? 'FINAL INCIDENT REPORT' : 'INCIDENT REPORT DRAFT', pageWidth / 2, 14, { align: 'center' });
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(`${formatAgency(agencyType)} | ${getIncidentReference(incident)}`, pageWidth / 2, 24, { align: 'center' });
  doc.setTextColor(0, 0, 0);

  const recorded = (head: string, rows: [string, string][], startY: number) => {
    autoTable(doc, {
      startY, head: [[head, 'Recorded information']], body: rows,
      margin: { left: margin, right: margin, top: 18, bottom: 20 },
      styles: { fontSize: 9, cellPadding: 3, overflow: 'linebreak', valign: 'top' },
      headStyles: { fillColor: headerColor, textColor: 255 },
      columnStyles: { 0: { cellWidth: 66, fontStyle: 'bold' }, 1: { cellWidth: pageWidth - margin * 2 - 66 } },
      rowPageBreak: 'auto',
    });
    return (doc as any).lastAutoTable.finalY + 8;
  };

  let y = recorded('Incident and source', [
    ['Incident location', reportText(incident?.location_address)],
    ['Incident time (reported)', incident?.occurred_at ? reportDate(incident.occurred_at) : reportText(incident?.occurred_at_text || details?.incident_time)],
    ['Report received', reportDate(incident?.created_at)],
    ['Resident reporter', reportText(incident?.reporter_name)],
    ['Incident status at export', getIncidentStatus(incident?.status, incident).label],
    ['Response resolved at', reportDate(incident?.resolved_at)],
    ['Resident initial account', reportText(incident?.description)],
  ], 44);
  y = recorded('Preparation, review and publication', reportAttributionRows(finalReport), y);
  if (y > 235) { doc.addPage(); y = 20; }
  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.text('Recorded response findings', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Missing fields are not recorded. A recorded zero is retained as zero.', margin, y + 6);
  const rows = reportDocumentRows(details);
  recorded(`${formatAgency(agencyType)} report fields`, rows.length ? rows : [['Response findings', 'Not recorded']], y + 11);

  const mediaUrls = getMediaUrls(incident, details);
  if (mediaUrls.length) await addMediaSection(doc, mediaUrls, margin, pageWidth, headerColor);
  const count = doc.getNumberOfPages();
  for (let page = 1; page <= count; page++) {
    doc.setPage(page);
    doc.setFontSize(8);
    doc.setTextColor(100, 100, 100);
    doc.text(`Page ${page} of ${count} | Generated ${reportDate(new Date().toISOString())}`,
      pageWidth / 2, doc.internal.pageSize.getHeight() - 10, { align: 'center' });
  }
  return doc;
}

// ============================================
// CSV EXPORT FOR BATCH OPERATIONS
// ============================================
export function parseResourcesCSV(csvContent: string): Promise<any[]> {
  return new Promise((resolve, reject) => {
    Papa.parse(csvContent, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        resolve(results.data);
      },
      error: (error: any) => {
        reject(error);
      }
    });
  });
}

export function generateResourcesCSVTemplate(): string {
  const headers = ['name', 'type', 'status', 'description'];
  const example = ['Ambulance Unit 1', 'vehicle', 'available', 'Emergency response ambulance'];
  
  return Papa.unparse({
    fields: headers,
    data: [example]
  });
}

export function downloadFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// ============================================
// MEDIA HANDLING FOR PDF REPORTS
// ============================================

/**
 * Extract media URLs from incident and report details
 */
function getMediaUrls(incident: any, details: any): string[] {
  const urls: string[] = [];
  
  // Get from incident.media_urls
  if (incident?.media_urls) {
    if (Array.isArray(incident.media_urls)) {
      urls.push(...incident.media_urls.filter((u: any) => typeof u === 'string'));
    } else if (typeof incident.media_urls === 'string') {
      try {
        const parsed = JSON.parse(incident.media_urls);
        if (Array.isArray(parsed)) {
          urls.push(...parsed.filter((u: any) => typeof u === 'string'));
        }
      } catch {
        // If not JSON, might be a single URL
        if (incident.media_urls.startsWith('http')) {
          urls.push(incident.media_urls);
        }
      }
    }
  }
  
  // Get from details.media_urls (from final report)
  if (details?.media_urls) {
    if (Array.isArray(details.media_urls)) {
      urls.push(...details.media_urls.filter((u: any) => typeof u === 'string'));
    } else if (typeof details.media_urls === 'string') {
      try {
        const parsed = JSON.parse(details.media_urls);
        if (Array.isArray(parsed)) {
          urls.push(...parsed.filter((u: any) => typeof u === 'string'));
        }
      } catch {
        if (details.media_urls.startsWith('http')) {
          urls.push(details.media_urls);
        }
      }
    }
  }
  
  // Deduplicate
  return [...new Set(urls)];
}

/**
 * Determine if URL is an image
 */
function isImageUrl(url: string): boolean {
  const imageExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg'];
  const urlLower = url.toLowerCase();
  return imageExtensions.some(ext => urlLower.includes(ext));
}

/**
 * Determine if URL is a video
 */
function isVideoUrl(url: string): boolean {
  const videoExtensions = ['.mp4', '.mov', '.avi', '.webm', '.mkv', '.m4v'];
  const urlLower = url.toLowerCase();
  return videoExtensions.some(ext => urlLower.includes(ext));
}

/**
 * Load image as base64 data URL
 * Uses fetch to bypass CORS restrictions in packaged Electron app
 */
async function loadImageAsDataUrl(url: string): Promise<string | null> {
  try {
    // Fetch the image as a blob to bypass CORS restrictions
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }
    
    const blob = await response.blob();
    
    // Convert blob to data URL using FileReader
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = reader.result as string;
        
        // Convert to canvas to ensure consistent format and compression
        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0);
              const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.8);
              resolve(compressedDataUrl);
            } else {
              resolve(dataUrl);
            }
          } catch (error) {
            resolve(dataUrl);
          }
        };
        img.onerror = (e) => {
          resolve(dataUrl);
        };
        img.src = dataUrl;
      };
      reader.onerror = (e) => {
        resolve(null);
      };
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    return null;
  }
}

/**
 * Create video thumbnail by loading first frame
 */
async function createVideoThumbnail(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.preload = 'metadata';
    
    video.onloadeddata = () => {
      try {
        // Seek to 1 second to get a better frame
        video.currentTime = 1;
      } catch (error) {
        console.error('Error seeking video:', error);
        resolve(null);
      }
    };
    
    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
          resolve(dataUrl);
        } else {
          resolve(null);
        }
      } catch (error) {
        console.error('Error creating video thumbnail:', error);
        resolve(null);
      }
    };
    
    video.onerror = () => {
      console.error('Unable to load a video attachment.');
      resolve(null);
    };
    
    video.src = url;
  });
}

/**
 * Add media/evidence section to PDF with images and video thumbnails
 */
async function addMediaSection(
  doc: jsPDF, 
  mediaUrls: string[], 
  margin: number, 
  pageWidth: number,
  headerColor: [number, number, number]
) {
  
  // Add new page for media
  doc.addPage();
  let yPos = 20;
  
  // Header for media section
  doc.setFillColor(...headerColor);
  doc.rect(0, 0, pageWidth, 35, 'F');
  
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('REPORT ATTACHMENTS', pageWidth / 2, 15, { align: 'center' });
  
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(`${mediaUrls.length} file(s) attached`, pageWidth / 2, 25, { align: 'center' });
  
  doc.setTextColor(0, 0, 0);
  yPos = 45;
  
  const maxImageWidth = pageWidth - 2 * margin;
  const maxImageHeight = 80;
  
  for (let i = 0; i < mediaUrls.length; i++) {
    const url = mediaUrls[i];
    const isImage = isImageUrl(url);
    const isVideo = isVideoUrl(url);
    
    // Check if we need a new page
    if (yPos > 240) {
      doc.addPage();
      yPos = 20;
    }
    
    // Media item number
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text(`${i + 1}. ${isVideo ? 'Video' : isImage ? 'Image' : 'File'}`, margin, yPos);
    yPos += 6;
    
    // URL
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(0, 0, 255);
    doc.textWithLink('Open original attachment', margin, yPos, { url });
    doc.setTextColor(0, 0, 0);
    yPos += 8;
    
    // Try to embed image or video thumbnail
    try {
      let dataUrl: string | null = null;
      
      // Load image or video thumbnail (without adding text to PDF)
      if (isImage) {
        dataUrl = await loadImageAsDataUrl(url);
      } else if (isVideo) {
        dataUrl = await createVideoThumbnail(url);
      }
      
      if (dataUrl) {
        // Calculate dimensions to fit within max bounds while maintaining aspect ratio
        const img = new Image();
        await new Promise<void>((resolve) => {
          img.onload = () => resolve();
          img.onerror = () => resolve();
          img.src = dataUrl!;
        });
        
        let imgWidth = img.width;
        let imgHeight = img.height;
        
        // Scale down if too large
        if (imgWidth > maxImageWidth) {
          const ratio = maxImageWidth / imgWidth;
          imgWidth = maxImageWidth;
          imgHeight = imgHeight * ratio;
        }
        
        if (imgHeight > maxImageHeight) {
          const ratio = maxImageHeight / imgHeight;
          imgHeight = maxImageHeight;
          imgWidth = imgWidth * ratio;
        }
        
        // Add image to PDF
        doc.addImage(dataUrl, 'JPEG', margin, yPos, imgWidth, imgHeight);
        yPos += imgHeight + 5;
        
        if (isVideo) {
          doc.setFontSize(8);
          doc.setTextColor(128, 128, 128);
          doc.text('(Video preview frame)', margin, yPos);
          yPos += 4;
        }
      } else {
        // Failed to load - show placeholder
        doc.setFontSize(9);
        doc.setTextColor(200, 0, 0);
        doc.text(`[${isVideo ? 'Video' : 'Image'} could not be loaded]`, margin, yPos);
        yPos += 5;
      }
    } catch (error) {
      doc.setFontSize(9);
      doc.setTextColor(200, 0, 0);
      doc.text('[Error loading media]', margin, yPos);
      yPos += 5;
    }
    
    doc.setTextColor(0, 0, 0);
    yPos += 10; // Spacing between media items
  }
}
