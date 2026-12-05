import jsPDF from 'jspdf';

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_X = 16;
const MARGIN_TOP = 14;
const MARGIN_BOTTOM = 14;
const CONTENT_WIDTH = A4_WIDTH_MM - MARGIN_X * 2;
const MAX_Y = A4_HEIGHT_MM - MARGIN_BOTTOM;

/**
 * Normalize Unicode characters that standard PDF Type1 fonts (Helvetica/Times)
 * cannot encode cleanly, preventing garbled glyphs in exported PDFs.
 */
function sanitizePdfText(value) {
  return String(value ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate and download a clean, ATS-standard A4 vector PDF directly via jsPDF.
 */
export function exportResumeToA4Pdf(resumeData, template = 'modern') {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true
  });

  const fontFamily = template === 'minimal' ? 'times' : 'helvetica';
  let y = MARGIN_TOP;

  const ensureSpace = (neededMm) => {
    if (y + neededMm > MAX_Y) {
      doc.addPage('a4', 'portrait');
      y = MARGIN_TOP;
    }
  };

  const drawSectionHeading = (title) => {
    ensureSpace(14);
    y += 3.2;
    doc.setFont(fontFamily, 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(17, 24, 39);
    doc.text(title.toUpperCase(), MARGIN_X, y);
    y += 1.6;
    doc.setDrawColor(180, 188, 198);
    doc.setLineWidth(0.35);
    doc.line(MARGIN_X, y, A4_WIDTH_MM - MARGIN_X, y);
    y += 4.2;
  };

  const drawWrappedParagraph = (text, {
    fontSize = 9.8,
    style = 'normal',
    color = [31, 41, 55],
    x = MARGIN_X,
    maxWidth = CONTENT_WIDTH,
    lineHeight = 4.3
  } = {}) => {
    const clean = sanitizePdfText(text);
    if (!clean) return;
    doc.setFont(fontFamily, style);
    doc.setFontSize(fontSize);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(clean, maxWidth);
    for (const line of lines) {
      ensureSpace(lineHeight + 1);
      doc.text(line, x, y);
      y += lineHeight;
    }
  };

  const drawBullet = (text) => {
    const clean = sanitizePdfText(text);
    if (!clean) return;
    const bulletIndent = 4.5;
    const lineHeight = 4.2;
    doc.setFont(fontFamily, 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(31, 41, 55);
    const lines = doc.splitTextToSize(clean, CONTENT_WIDTH - bulletIndent);
    lines.forEach((line, idx) => {
      ensureSpace(lineHeight + 1);
      if (idx === 0) {
        doc.text('•', MARGIN_X + 1.2, y);
      }
      doc.text(line, MARGIN_X + bulletIndent, y);
      y += lineHeight;
    });
  };

  // ---------------- HEADER ----------------
  const info = resumeData?.personalInfo || {};
  const fullName = sanitizePdfText(info.fullName || 'Candidate Name').toUpperCase();

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(18);
  doc.setTextColor(10, 15, 28);
  doc.text(fullName, A4_WIDTH_MM / 2, y, { align: 'center' });
  y += 5.5;

  const contactParts = [
    info.email,
    info.phone,
    info.location,
    info.linkedin,
    info.github,
    info.portfolio
  ]
    .map(sanitizePdfText)
    .filter(Boolean);

  if (contactParts.length > 0) {
    doc.setFont(fontFamily, 'normal');
    doc.setFontSize(9);
    doc.setTextColor(75, 85, 99);
    const contactLine = contactParts.join('  |  ');
    const contactLines = doc.splitTextToSize(contactLine, CONTENT_WIDTH);
    for (const line of contactLines) {
      doc.text(line, A4_WIDTH_MM / 2, y, { align: 'center' });
      y += 4;
    }
  }

  y += 0.8;
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.45);
  doc.line(MARGIN_X, y, A4_WIDTH_MM - MARGIN_X, y);
  y += 2;

  // ---------------- SUMMARY ----------------
  if (resumeData?.summary) {
    drawSectionHeading('Professional Summary');
    drawWrappedParagraph(resumeData.summary, { fontSize: 9.6, lineHeight: 4.3 });
    y += 1;
  }

  // ---------------- TECHNICAL SKILLS ----------------
  const skills = resumeData?.skills || {};
  const skillRows = [
    ['Languages', skills.languages],
    ['Frameworks & Libraries', skills.frameworks],
    ['Tools, Databases & Cloud', skills.toolsAndCloud],
    ['Methodologies', skills.methodologies]
  ].filter(([, items]) => Array.isArray(items) && items.length > 0);

  if (skillRows.length > 0) {
    drawSectionHeading('Technical Skills');
    for (const [label, items] of skillRows) {
      const cleanItems = items.map(sanitizePdfText).filter(Boolean).join(', ');
      if (!cleanItems) continue;
      const prefix = `${label}: `;
      doc.setFont(fontFamily, 'bold');
      doc.setFontSize(9.5);
      const prefixWidth = doc.getTextWidth(prefix);
      doc.setFont(fontFamily, 'normal');
      const fullText = `${prefix}${cleanItems}`;
      const wrapped = doc.splitTextToSize(fullText, CONTENT_WIDTH);

      wrapped.forEach((line, idx) => {
        ensureSpace(4.5);
        if (idx === 0 && line.startsWith(prefix)) {
          doc.setFont(fontFamily, 'bold');
          doc.setTextColor(17, 24, 39);
          doc.text(prefix, MARGIN_X, y);
          doc.setFont(fontFamily, 'normal');
          doc.setTextColor(31, 41, 55);
          doc.text(line.slice(prefix.length), MARGIN_X + prefixWidth, y);
        } else {
          doc.setFont(fontFamily, 'normal');
          doc.setTextColor(31, 41, 55);
          doc.text(line, MARGIN_X, y);
        }
        y += 4.2;
      });
    }
    y += 1;
  }

  // ---------------- WORK EXPERIENCE ----------------
  if (Array.isArray(resumeData?.experience) && resumeData.experience.length > 0) {
    drawSectionHeading('Work Experience');
    for (const exp of resumeData.experience) {
      ensureSpace(14);
      const title = sanitizePdfText(exp.title || '');
      const dateStr = [exp.startDate, exp.endDate].map(sanitizePdfText).filter(Boolean).join(' - ');

      doc.setFont(fontFamily, 'bold');
      doc.setFontSize(10);
      doc.setTextColor(17, 24, 39);
      doc.text(title, MARGIN_X, y);

      if (dateStr) {
        doc.setFont(fontFamily, 'normal');
        doc.setFontSize(9);
        doc.setTextColor(75, 85, 99);
        doc.text(dateStr, A4_WIDTH_MM - MARGIN_X, y, { align: 'right' });
      }
      y += 4.2;

      const company = sanitizePdfText(exp.company || '');
      const loc = sanitizePdfText(exp.location || '');
      if (company || loc) {
        doc.setFont(fontFamily, 'italic');
        doc.setFontSize(9.3);
        doc.setTextColor(55, 65, 81);
        if (company) doc.text(company, MARGIN_X, y);
        if (loc) doc.text(loc, A4_WIDTH_MM - MARGIN_X, y, { align: 'right' });
        y += 4.2;
      }

      if (Array.isArray(exp.bullets)) {
        for (const bullet of exp.bullets) {
          drawBullet(bullet);
        }
      }
      y += 2;
    }
  }

  // ---------------- KEY PROJECTS ----------------
  if (Array.isArray(resumeData?.projects) && resumeData.projects.length > 0) {
    drawSectionHeading('Key Projects');
    for (const proj of resumeData.projects) {
      ensureSpace(12);
      const name = sanitizePdfText(proj.name || proj.title || 'Project');
      const stack = Array.isArray(proj.techStack) && proj.techStack.length > 0
        ? proj.techStack.map(sanitizePdfText).filter(Boolean).join(', ')
        : '';

      doc.setFont(fontFamily, 'bold');
      doc.setFontSize(10);
      doc.setTextColor(17, 24, 39);
      const nameWidth = doc.getTextWidth(name);

      doc.setFont(fontFamily, 'normal');
      doc.setFontSize(8.8);
      const stackWidth = stack ? doc.getTextWidth(stack) : 0;

      // Render project title and tech stack cleanly without overlapping
      doc.setFont(fontFamily, 'bold');
      doc.setFontSize(10);
      doc.text(name, MARGIN_X, y);

      if (stack) {
        doc.setFont(fontFamily, 'italic');
        doc.setFontSize(8.8);
        doc.setTextColor(75, 85, 99);
        if (nameWidth + stackWidth + 8 <= CONTENT_WIDTH) {
          doc.text(stack, A4_WIDTH_MM - MARGIN_X, y, { align: 'right' });
          y += 4.3;
        } else {
          y += 4.1;
          drawWrappedParagraph(`Tech Stack: ${stack}`, {
            fontSize: 8.8,
            style: 'italic',
            color: [75, 85, 99],
            lineHeight: 3.9
          });
        }
      } else {
        y += 4.3;
      }

      if (proj.description) {
        drawWrappedParagraph(proj.description, { fontSize: 9.4, lineHeight: 4.1 });
      }
      if (Array.isArray(proj.bullets)) {
        for (const bullet of proj.bullets) {
          drawBullet(bullet);
        }
      }
      y += 2;
    }
  }

  // ---------------- EDUCATION ----------------
  if (Array.isArray(resumeData?.education) && resumeData.education.length > 0) {
    drawSectionHeading('Education');
    for (const edu of resumeData.education) {
      ensureSpace(10);
      const degreeText = sanitizePdfText(edu.degree || '');
      const fieldText = sanitizePdfText(edu.fieldOfStudy || '');
      const institutionText = sanitizePdfText(edu.institution || '');
      const dateText = sanitizePdfText(edu.graduationYear || '');

      const primaryLine = [
        fieldText && !degreeText.toLowerCase().includes(fieldText.toLowerCase())
          ? `${degreeText} in ${fieldText}`
          : degreeText,
        institutionText
      ].filter(Boolean).join(' - ');

      doc.setFont(fontFamily, 'bold');
      doc.setFontSize(9.6);
      doc.setTextColor(17, 24, 39);
      const maxTitleWidth = dateText ? CONTENT_WIDTH - 36 : CONTENT_WIDTH;
      const titleLines = doc.splitTextToSize(primaryLine, maxTitleWidth);

      titleLines.forEach((line, idx) => {
        ensureSpace(4.4);
        doc.text(line, MARGIN_X, y);
        if (idx === 0 && dateText) {
          doc.setFont(fontFamily, 'normal');
          doc.setFontSize(9);
          doc.setTextColor(75, 85, 99);
          doc.text(dateText, A4_WIDTH_MM - MARGIN_X, y, { align: 'right' });
          doc.setFont(fontFamily, 'bold');
          doc.setFontSize(9.6);
          doc.setTextColor(17, 24, 39);
        }
        y += 4.2;
      });

      if (edu.gpa) {
        drawWrappedParagraph(`GPA / Honors: ${edu.gpa}`, {
          fontSize: 9,
          color: [75, 85, 99],
          lineHeight: 4
        });
      }
    }
  }

  // ---------------- CERTIFICATIONS ----------------
  const certs = Array.isArray(resumeData?.certifications)
    ? resumeData.certifications.map(sanitizePdfText).filter(Boolean)
    : [];
  if (certs.length > 0) {
    drawSectionHeading('Certifications');
    for (const cert of certs) {
      drawBullet(cert);
    }
  }

  const fileName = `${sanitizePdfText(info.fullName || 'Tailored').replace(/\s+/g, '_')}_Resume.pdf`;
  doc.save(fileName);
  return fileName;
}
