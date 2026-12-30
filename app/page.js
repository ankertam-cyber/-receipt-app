'use client';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Upload, FileText, Trash2, Loader2, AlertCircle, CheckCircle,
  Edit, Eraser, FileDown, FileSpreadsheet, PlusCircle, Briefcase,
  User, BarChart3, Receipt
} from 'lucide-react';
import { claimCategory, fillCompanySheet, isCompanySheet } from './company-claim.mjs';
import { readWalletLog } from './wallet-log.mjs';
import localforage from 'localforage';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';

if (typeof window !== 'undefined') {
  localforage.config({ name: 'ReceiptManager', storeName: 'receipts_store' });
}

const EMPLOYEE_NAME = 'anker';
const PERSONAL_CATEGORIES = ['Food & Dining', 'Transport', 'Shopping', 'Bills & Subscriptions', 'Entertainment', 'Health', 'Others'];
const WORK_CATEGORIES = ['Client Entertainment', 'Business Travel', 'Office Supplies', 'Software/Tools', 'Others'];

function loadExcelJS() {
  return new Promise((resolve, reject) => {
    if (typeof window !== 'undefined' && window.ExcelJS) return resolve(window.ExcelJS);
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
    script.onload = () => resolve(window.ExcelJS);
    script.onerror = () => reject(new Error('無法載入 Excel 元件，請檢查網絡連線'));
    document.head.appendChild(script);
  });
}

function colNumToLetter(num) {
  let s = '';
  while (num > 0) {
    const m = (num - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

export default function Home() {
  const [receipts, setReceipts] = useState([]);
  const [activeTab, setActiveTab] = useState('expenses'); // 'expenses' | 'dashboard' | 'claim'
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [scopeFilter, setScopeFilter] = useState('ALL'); // 'ALL' | 'WORK' | 'PERSONAL'
  const [dashScope, setDashScope] = useState('ALL');

  const [isUploading, setIsUploading] = useState(false);
  const [isExportingPDF, setIsExportingPDF] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });

  const [editModal, setEditModal] = useState({ isOpen: false, isNew: false, data: {} });
  const [imageModal, setImageModal] = useState({ isOpen: false, src: '' });
  const [clearModalOpen, setClearModalOpen] = useState(false);

  // Excel Template State
  const [templateFileName, setTemplateFileName] = useState('');
  const [templateBuffer, setTemplateBuffer] = useState(null);
  const [sheetNames, setSheetNames] = useState([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [startRow, setStartRow] = useState(7);
  const [colMap, setColMap] = useState({ ref: 'B', date: 'C', cat: 'D', merchant: 'E', amount: 'J', notes: 'F' });
  const [clearOldRows, setClearOldRows] = useState(true);
  const [detectedHint, setDetectedHint] = useState('');

  const fileInputRef = useRef(null);
  const pdfContainerRef = useRef(null);

  const showMessage = (type, text) => {
    setMessage({ type, text });
    if (type === 'success') setTimeout(() => setMessage({ type: '', text: '' }), 4000);
  };

  const saveData = async (newData) => {
    try {
      const sorted = [...newData].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      await localforage.setItem('receipts', sorted);
      setReceipts(sorted);
    } catch (err) {
      throw new Error('儲存失敗，可能空間不足。');
    }
  };

  // Load existing localforage records + handle Apple Wallet URL auto_add
  useEffect(() => {
    const init = async () => {
      let current = [];
      try {
        const stored = await localforage.getItem('receipts');
        if (stored && Array.isArray(stored)) {
          current = stored.map((r) => ({
            ...r,
            project: r.project || '',
            category: r.category || '未分類',
            scope: r.scope || 'WORK', // Preserve all existing records as WORK by default
            claimStatus: r.claimStatus || 'UNCLAIMED',
          }));
          current.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
        }
      } catch (err) {
        showMessage('error', '無法讀取本地資料。');
      }

      // Check Apple Wallet / Shortcuts URL params
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        if (params.has('auto_add') || params.has('amount')) {
          const rawAmt = (params.get('amount') || '0').replace(/[^0-9.]/g, '');
          const amount = parseFloat(rawAmt);
          const merchant = (params.get('merchant') || 'Apple Pay 消費').trim();
          const card = (params.get('card') || 'Apple Wallet').trim();
          const today = new Date().toISOString().split('T')[0];
          const date = (params.get('date') || today).slice(0, 10);
          const scopeParam = (params.get('scope') || '').toUpperCase();

          try {
            window.history.replaceState({}, document.title, window.location.pathname);
          } catch (e) {}

          if (!isNaN(amount) && amount > 0) {
            if (scopeParam === 'WORK' || scopeParam === 'PERSONAL') {
              const newRec = {
                id: crypto.randomUUID(),
                date,
                uploadedAt: new Date().toISOString(),
                project: card,
                category: scopeParam === 'WORK' ? WORK_CATEGORIES[0] : PERSONAL_CATEGORIES[0],
                merchant,
                amount,
                scope: scopeParam,
                claimStatus: 'UNCLAIMED',
                base64Image: '',
              };
              current = [...current, newRec].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
              await localforage.setItem('receipts', current);
              showMessage('success', `✅ 已自動存入：${merchant} $${amount}`);
            } else {
              setEditModal({
                isOpen: true,
                isNew: true,
                data: {
                  id: crypto.randomUUID(),
                  date,
                  amount,
                  merchant,
                  project: card,
                  category: PERSONAL_CATEGORIES[0],
                  scope: 'PERSONAL',
                  claimStatus: 'UNCLAIMED',
                  base64Image: '',
                },
              });
            }
          }
        }
      }

      setReceipts(current);
    };
    init();
  }, []);

  const compressImage = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onerror = reject;
      reader.onload = (e) => {
        const img = new Image();
        img.src = e.target.result;
        img.onerror = reject;
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX = 1024;
          let { width, height } = img;
          if (width > MAX || height > MAX) {
            if (width > height) {
              height = Math.round((height * MAX) / width);
              width = MAX;
            } else {
              width = Math.round((width * MAX) / height);
              height = MAX;
            }
          }
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d').drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.75));
        };
      };
    });

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return showMessage('error', '請上傳圖片。');
    if (file.size > 20 * 1024 * 1024) return showMessage('error', '圖片不能超過 20MB。');
    setIsUploading(true);
    setMessage({ type: '', text: '' });
    try {
      const base64Full = await compressImage(file);
      if (receipts.some((r) => r.base64Image && r.base64Image === base64Full)) {
        throw new Error('圖片已存在列表中，已攔截重複上傳。');
      }
      const res = await fetch('/api/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64Image: base64Full, mimeType: 'image/jpeg' }),
      });
      const parsed = await res.json();
      if (!res.ok) throw new Error(parsed.details || parsed.error || '解析失敗');
      const apiWarning = parsed._warning || null;

      const isValidDate = (d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d).getTime());
      const newDate = isValidDate(parsed.date)
        ? parsed.date
        : (() => {
            const attempt = parsed.date ? new Date(parsed.date) : null;
            return attempt && !isNaN(attempt.getTime())
              ? attempt.toISOString().split('T')[0]
              : new Date().toISOString().split('T')[0];
          })();
      const newMerchant = parsed.merchant || '未辨識商家';
      const newAmount = Number(parsed.amount) || 0;

      if (receipts.some((r) => r.date === newDate && r.merchant === newMerchant && r.amount === newAmount)) {
        throw new Error(`發現重複單據：${newDate} 於 ${newMerchant} 消費 $${newAmount}。`);
      }

      const newReceipt = {
        id: crypto.randomUUID(),
        date: newDate,
        uploadedAt: new Date().toISOString(),
        project: parsed.project || '',
        category: claimCategory(parsed.category),
        merchant: newMerchant,
        amount: newAmount,
        scope: 'WORK',
        claimStatus: 'UNCLAIMED',
        base64Image: base64Full,
      };
      await saveData([...receipts, newReceipt]);
      if (apiWarning) {
        showMessage('error', `⚠️ ${apiWarning}，請點擊 ✏️ 修改日期及金額。`);
      } else {
        showMessage('success', '✅ 單據解析成功！');
      }
    } catch (err) {
      showMessage('error', err.message);
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleScope = async (id) => {
    const updated = receipts.map((r) => {
      if (r.id !== id) return r;
      const nextScope = r.scope === 'WORK' ? 'PERSONAL' : 'WORK';
      return { ...r, scope: nextScope };
    });
    await saveData(updated);
  };

  const handleDelete = async (id) => {
    try {
      await saveData(receipts.filter((r) => r.id !== id));
      showMessage('success', '單據已刪除。');
    } catch (err) {
      showMessage('error', '刪除失敗。');
    }
  };

  // Filtered lists
  const monthReceipts = useMemo(
    () => receipts.filter((r) => !selectedMonth || r.date.startsWith(selectedMonth)),
    [receipts, selectedMonth]
  );

  const visibleReceipts = useMemo(
    () => monthReceipts.filter((r) => scopeFilter === 'ALL' || r.scope === scopeFilter),
    [monthReceipts, scopeFilter]
  );

  const workReceipts = useMemo(
    () => monthReceipts.filter((r) => r.scope === 'WORK'),
    [monthReceipts]
  );

  const workTotal = useMemo(() => workReceipts.reduce((s, r) => s + Number(r.amount || 0), 0), [workReceipts]);
  const personalTotal = useMemo(
    () => monthReceipts.filter((r) => r.scope === 'PERSONAL').reduce((s, r) => s + Number(r.amount || 0), 0),
    [monthReceipts]
  );

  // Dashboard stats
  const dashItems = useMemo(
    () => monthReceipts.filter((r) => dashScope === 'ALL' || r.scope === dashScope),
    [monthReceipts, dashScope]
  );
  const dashTotal = useMemo(() => dashItems.reduce((s, r) => s + Number(r.amount || 0), 0), [dashItems]);
  const categoryBreakdown = useMemo(() => {
    const map = {};
    dashItems.forEach((r) => {
      const k = r.scope === 'WORK' ? claimCategory(r.category) : r.category || '未分類';
      map[k] = (map[k] || 0) + Number(r.amount || 0);
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [dashItems]);

  // Excel Template Inspection
  const handleTemplateUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const ExcelJS = await loadExcelJS();

      const buf = await file.arrayBuffer();


      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf);
      setTemplateFileName(file.name);
      setTemplateBuffer(buf);
      const names = wb.worksheets.map((w) => w.name);
      setSheetNames(names);
      setSelectedSheet(names[0] || '');

      const ws = wb.worksheets[0];
      if (ws) {
        let headerRow = 5;
        const detected = {};
        for (let r = 1; r <= Math.min(15, ws.rowCount); r++) {
          const row = ws.getRow(r);
          let hits = 0;
          const temp = {};
          row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
            const v = String(cell.value?.text || cell.value || '').trim().toLowerCase();
            if (!v) return;
            const col = colNumToLetter(colNumber);
            if (v.includes('expense') || v.includes('amount') || v.includes('total')) { temp.amount = col; hits++; }
            else if (v.includes('date')) { temp.date = col; hits++; }
            else if (v.includes('project') || v.includes('category')) { temp.cat = col; hits++; }
            else if (v.includes('desc') || v.includes('merchant') || v.includes('item')) { temp.merchant = col; hits++; }
            else if (v === '#' || v.includes('ref') || v.includes('no.')) { temp.ref = col; hits++; }
            else if (v.includes('from place') || v.includes('transportation') || v.includes('people')) { hits++; }
          });
          if (hits >= 2) {
            headerRow = r;
            Object.assign(detected, temp);
            break;
          }
        }

        let dataStart = headerRow + 1;
        for (let r = headerRow + 1; r <= Math.min(headerRow + 5, ws.rowCount); r++) {
          const c3 = ws.getCell(`C${r}`);
          const c4 = ws.getCell(`D${r}`);
          const isMerged = (c3.isMerged && c3.master !== c3) || (c4.isMerged && c4.master !== c4);
          if (!isMerged) {
            dataStart = r;
            break;
          }
        }

        const sampleRow = ws.getRow(dataStart);
        sampleRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
          const col = colNumToLetter(colNumber);
          const val = cell.value;
          if (!detected.ref && colNumber <= 2 && typeof val === 'number') detected.ref = col;
          if (!detected.date && (val instanceof Date || /^\d{1,2}\/\d{1,2}\/\d{4}/.test(String(val)))) detected.date = col;
          if (!detected.amount && colNumber >= 5 && typeof val === 'number') detected.amount = col;
        });

        setStartRow(dataStart);
        setColMap((prev) => ({ ...prev, ...detected }));
        setDetectedHint(`自動偵測：標題第 ${headerRow} 行，資料由第 ${dataStart} 行開始，金額欄 ${detected.amount || colMap.amount}`);
      }
      showMessage('success', '✅ 已載入 Excel 範本，欄位已自動對位！');
    } catch (err) {
      showMessage('error', err.message || '載入範本失敗');
    }
  };

  // Excel Export (Template or Clean Fallback)
  const exportExcel = async () => {
    if (!workReceipts.length) return showMessage('error', `${selectedMonth} 沒有 Work 可報銷單據。`);
    try {
      const ExcelJS = await loadExcelJS();
      const wb = new ExcelJS.Workbook();
      let ws;
      let rStart = startRow;
      let totalRowIdx = -1;

      let buffer = templateBuffer;
      if (!buffer) {
        const response = await fetch('/hr-claim.xlsx');
        if (!response.ok) throw new Error('載入公司範本失敗');
        buffer = await response.arrayBuffer();
      }
      await wb.xlsx.load(buffer);
      ws = wb.getWorksheet(selectedSheet) || wb.worksheets[0];
      if (isCompanySheet(ws)) {
        fillCompanySheet(ws, workReceipts, selectedMonth, EMPLOYEE_NAME, clearOldRows);
      } else {
        if (ws.getCell('C2').text.trim() === 'Monthly Expenses' && ws.getCell('J5').text.trim() === 'Expense ($)') {
          throw new Error('公司範本標題已被覆寫，請重新整理頁面使用內置公司範本');
        }
        for (let r = rStart; r <= ws.rowCount; r++) {
          const amtCell = ws.getCell(`${colMap.amount}${r}`);
          const isTotalFormula = amtCell.type === ExcelJS.ValueType.Formula || (amtCell.value && amtCell.value.formula);
          const rowText = String(ws.getCell(`${colMap.merchant}${r}`).value || '') + String(ws.getCell(`I${r}`).value || '');
          if ((isTotalFormula && /^SUM\(/i.test(amtCell.formula || '')) || rowText.trim().toLowerCase() === 'total') {
            totalRowIdx = r;
            break;
          }
        }

        if (clearOldRows) {
          const colsToClear = Object.values(colMap);
          const endClear = totalRowIdx > 0 ? totalRowIdx - 1 : ws.rowCount;
          for (let r = rStart; r <= endClear; r++) {
            colsToClear.forEach((col) => {
              const c = ws.getCell(`${col}${r}`);
              if (c.isMerged && c.master !== c) return;
              if (c.type === ExcelJS.ValueType.Formula || (c.value && c.value.formula)) return;
              c.value = null;
            });
          }
        }
        const end = rStart + workReceipts.length;
        if (totalRowIdx < 0) totalRowIdx = Math.max(ws.rowCount + 1, end);
        if (totalRowIdx < end) {
          ws.insertRows(totalRowIdx, Array.from({ length: end - totalRowIdx }, () => []), 'i+');
          totalRowIdx = end;
        } else if (clearOldRows && end < totalRowIdx) {
          ws.spliceRows(end, totalRowIdx - end);
          totalRowIdx = end;
        }
        workReceipts.forEach((item, idx) => {
          const r = rStart + idx;
          const pairs = [
            [colMap.ref, idx + 1], [colMap.date, item.date],
            [colMap.cat, item.project || claimCategory(item.category)],
            [colMap.merchant, item.merchant], [colMap.notes, EMPLOYEE_NAME],
            [colMap.amount, Number(item.amount)],
          ];
          pairs.forEach(([col, val]) => {
            const cell = ws.getCell(col + r);
            if (cell.isMerged && cell.master !== cell) throw new Error('請檢查起始行及合併儲存格');
            cell.value = val;
          });
        });
        ws.getCell(colMap.amount + totalRowIdx).value = {
          formula: 'SUM(' + colMap.amount + rStart + ':' + colMap.amount + (end - 1) + ')',
          result: workTotal,
        };
      }
      wb.calcProperties.fullCalcOnLoad = true;
      const outBuf = await wb.xlsx.writeBuffer();
      const blob = new Blob([outBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `HR_Claim_${selectedMonth}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
      showMessage('success', '✅ Excel (.xlsx) 檔案已下載！');
    } catch (err) {
      showMessage('error', 'Excel 匯出失敗：' + err.message);
    }
  };

  // A4 HR Claim PDF (Strictly Work items)
  const exportPDF = async () => {
    if (!workReceipts.length) return showMessage('error', `${selectedMonth} 沒有 Work 可報銷單據。`);
    setIsExportingPDF(true);
    try {
      const doc = new jsPDF();
      const canvas = await html2canvas(pdfContainerRef.current, { scale: 2, useCORS: true });
      const tableImgData = canvas.toDataURL('image/png');

      const margin = 14;
      const pdfWidth = doc.internal.pageSize.getWidth() - margin * 2;
      const imgProps = doc.getImageProperties(tableImgData);
      const pdfHeight = (imgProps.height * pdfWidth) / imgProps.width;

      doc.addImage(tableImgData, 'PNG', margin, 20, pdfWidth, pdfHeight);
      let currentY = 20;
      let col = 0;
      let rowMaxHeight = 0;
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const colWidth = (pageWidth - margin * 2 - 10) / 2;

      const withImages = workReceipts.filter((r) => r.base64Image);
      for (let i = 0; i < withImages.length; i++) {
        const r = withImages[i];
        if (i === 0) {
          doc.addPage();
          doc.setFontSize(16);
          doc.text(`Receipt Attachments (${selectedMonth})`, margin, 18);
          currentY = 28;
        }
        const imgP = doc.getImageProperties(r.base64Image);
        let finalWidth = colWidth;
        let finalHeight = (imgP.height * finalWidth) / imgP.width;
        const maxHeight = (pageHeight - margin * 2) / 2.2;
        if (finalHeight > maxHeight) {
          finalHeight = maxHeight;
          finalWidth = (imgP.width * finalHeight) / imgP.height;
        }
        if (currentY + finalHeight + 15 > pageHeight - margin) {
          if (col === 1) {
            doc.addPage();
            currentY = 20;
            col = 0;
            rowMaxHeight = 0;
          } else if (col === 0 && currentY > margin + 15) {
            doc.addPage();
            currentY = 20;
            rowMaxHeight = 0;
          }
        }
        const currentX = margin + col * (colWidth + 10);
        doc.setFontSize(10);
        doc.text(`#${i + 1} | ${r.date} | $${r.amount}`, currentX, currentY - 3);
        doc.addImage(r.base64Image, 'JPEG', currentX + (colWidth - finalWidth) / 2, currentY, finalWidth, finalHeight);
        if (finalHeight > rowMaxHeight) rowMaxHeight = finalHeight;
        col++;
        if (col === 2) {
          col = 0;
          currentY += rowMaxHeight + 15;
          rowMaxHeight = 0;
        }
      }

      // Mark Work items as EXPORTED
      await saveData(receipts.map((r) => (r.date.startsWith(selectedMonth) && r.scope === 'WORK' ? { ...r, claimStatus: 'EXPORTED' } : r)));
      doc.save(`HR_Claim_${selectedMonth}.pdf`);
      showMessage('success', '✅ PDF 下載成功！');
    } catch (err) {
      showMessage('error', 'PDF 匯出失敗：' + err.message);
    } finally {
      setIsExportingPDF(false);
    }
  };

  const importWallet = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const stored = (await localforage.getItem('receipts')) ?? [];
      if (!Array.isArray(stored)) throw new Error('未能讀取原有單據。');
      const { added, skipped } = readWalletLog(text, stored);
      if (added.length) await saveData([...stored, ...added]);
      showMessage('success', '已匯入 Personal ' + added.length + ' 筆，略過已入帳 ' + skipped + ' 筆。');
    } catch (err) {
      showMessage('error', err.message || '未能匯入本機檔案。');
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 pb-24 font-sans">
      <div className="max-w-md mx-auto bg-slate-50 min-h-screen shadow-xl relative">
        {/* Header */}
        <div className="bg-gradient-to-br from-blue-600 via-blue-700 to-indigo-800 p-5 text-white rounded-b-3xl shadow-lg">
          <h1 className="text-lg font-bold flex items-center justify-center gap-2">
            <FileText className="w-5 h-5" /> 單據管理與報銷系統
          </h1>
          <div className="text-center mt-3">
            <p className="text-xs text-blue-100">本月 Work 可報銷金額 ({selectedMonth})</p>
            <p className="text-3xl font-extrabold mt-0.5">${workTotal.toLocaleString()}</p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 mt-3 text-xs">
            <div className="bg-white/15 rounded-2xl p-2 text-center">
              <span className="text-blue-100 block">Work 報銷</span>
              <span className="font-bold text-sm">${workTotal.toLocaleString()}</span>
            </div>
            <div className="bg-white/15 rounded-2xl p-2 text-center">
              <span className="text-blue-100 block">Personal 私人</span>
              <span className="font-bold text-sm">${personalTotal.toLocaleString()}</span>
            </div>
          </div>
        </div>

        {message.text && (
          <div className={`mx-4 mt-3 p-3 border-l-4 flex items-start gap-2 rounded-r-xl text-xs font-medium ${message.type === 'error' ? 'bg-red-50 border-red-500 text-red-700' : 'bg-green-50 border-green-500 text-green-700'}`}>
            {message.type === 'error' ? <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /> : <CheckCircle className="w-4 h-4 shrink-0 mt-0.5" />}
            <p>{message.text}</p>
          </div>
        )}

        {/* TAB 1: EXPENSES */}
        {activeTab === 'expenses' && (
          <div className="p-4 space-y-3">
            <input type="file" accept="image/*" onChange={handleFileUpload} className="hidden" ref={fileInputRef} />
            <div className="grid grid-cols-2 gap-2.5">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading}
                className="col-span-2 flex items-center justify-center gap-2 bg-blue-50/70 border-2 border-dashed border-blue-400 text-blue-700 py-3 rounded-2xl font-semibold text-sm active:scale-[0.98]"
              >
                {isUploading ? <Loader2 className="animate-spin w-4 h-4" /> : <Upload className="w-4 h-4" />}
                {isUploading ? 'AI 解析中...' : '上傳單據 / 影相'}
              </button>

              <button
                onClick={() =>
                  setEditModal({
                    isOpen: true,
                    isNew: true,
                    data: {
                      id: crypto.randomUUID(),
                      date: `${selectedMonth}-08`,
                      amount: '',
                      project: '',
                      category: WORK_CATEGORIES[0],
                      merchant: '',
                      scope: 'WORK',
                      claimStatus: 'UNCLAIMED',
                      base64Image: '',
                    },
                  })
                }
                className="flex items-center justify-center gap-1.5 bg-white border border-slate-200 text-slate-700 py-2.5 rounded-xl text-xs font-semibold shadow-sm"
              >
                <PlusCircle className="w-4 h-4 text-blue-600" /> 手動入單
              </button>

              <button
                onClick={() => setClearModalOpen(true)}
                disabled={!monthReceipts.length}
                className="flex items-center justify-center gap-1.5 bg-white border border-rose-200 text-rose-600 py-2.5 rounded-xl text-xs font-semibold shadow-sm disabled:opacity-40"
              >
                <Eraser className="w-4 h-4" /> 新月份清除
              </button>

              <button
                onClick={exportExcel}
                disabled={!workReceipts.length}
                className="flex items-center justify-center gap-1.5 bg-emerald-600 text-white py-2.5 rounded-xl text-xs font-semibold shadow-sm disabled:opacity-40"
              >
                <FileSpreadsheet className="w-4 h-4" /> 匯出 Excel
              </button>

              <button
                onClick={exportPDF}
                disabled={!workReceipts.length || isExportingPDF}
                className="flex items-center justify-center gap-1.5 bg-indigo-600 text-white py-2.5 rounded-xl text-xs font-semibold shadow-sm disabled:opacity-40"
              >
                {isExportingPDF ? <Loader2 className="animate-spin w-4 h-4" /> : <FileDown className="w-4 h-4" />} 匯出 PDF
              </button>
            </div>

            {/* Filter Bar */}
            <div className="flex items-center justify-between gap-2 bg-white p-2 rounded-2xl border border-slate-200">
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1 text-xs font-semibold"
              />
              <div className="flex bg-slate-100 p-0.5 rounded-xl text-xs font-semibold">
                {['ALL', 'WORK', 'PERSONAL'].map((s) => (
                  <button
                    key={s}
                    onClick={() => setScopeFilter(s)}
                    className={`px-2.5 py-1 rounded-lg ${scopeFilter === s ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
                  >
                    {s === 'ALL' ? '全部' : s === 'WORK' ? 'Work' : 'Personal'}
                  </button>
                ))}
              </div>
            </div>

            {/* Receipt Cards */}
            <div className="space-y-2.5">
              {visibleReceipts.length === 0 ? (
                <div className="bg-white rounded-2xl p-8 text-center text-xs text-slate-400 border border-slate-200">
                  本月暫時未有單據，撳上方「上傳單據」或「手動入單」開始。
                </div>
              ) : (
                visibleReceipts.map((r, i) => (
                  <div key={r.id} className="bg-white rounded-2xl p-3 border border-slate-200 shadow-sm flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-xs font-bold text-slate-400 w-5">#{i + 1}</span>
                      {r.base64Image ? (
                        <img
                          src={r.base64Image}
                          onClick={() => setImageModal({ isOpen: true, src: r.base64Image })}
                          className="w-12 h-12 object-cover rounded-xl border cursor-pointer shrink-0"
                          alt="receipt"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400 shrink-0">
                          <Receipt className="w-5 h-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-slate-900 truncate">{r.merchant}</p>
                        <p className="text-[11px] text-slate-500">{r.date} · {r.scope === 'WORK' ? claimCategory(r.category) : r.category}</p>
                        <div className="flex items-center gap-1 mt-1">
                          {r.project && <span className="bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded text-[10px] font-bold">{r.project}</span>}
                          <button
                            onClick={() => setEditModal({ isOpen: true, isNew: false, data: r })}
                            className="text-blue-500 p-0.5"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button onClick={() => handleDelete(r.id)} className="text-rose-400 p-0.5">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <span className="font-extrabold text-sm text-slate-900">${Number(r.amount).toLocaleString()}</span>
                      <button
                        onClick={() => toggleScope(r.id)}
                        className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                          r.scope === 'WORK' ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {r.scope === 'WORK' ? <Briefcase className="w-3 h-3" /> : <User className="w-3 h-3" />}
                        {r.scope === 'WORK' ? 'Work' : 'Personal'}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 2: DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="p-4 space-y-4">
            <div className="flex items-center justify-between gap-2 bg-white p-2.5 rounded-2xl border border-slate-200">
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
              />
              <div className="flex bg-slate-100 p-0.5 rounded-xl text-xs font-semibold">
                {['ALL', 'PERSONAL', 'WORK'].map((s) => (
                  <button
                    key={s}
                    onClick={() => setDashScope(s)}
                    className={`px-2.5 py-1 rounded-lg ${dashScope === s ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
                  >
                    {s === 'ALL' ? 'All' : s === 'PERSONAL' ? 'Personal' : 'Work'}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-slate-900 text-white rounded-2xl p-4 shadow-md">
              <p className="text-xs text-slate-300">本月總消費 ({selectedMonth} · {dashScope})</p>
              <p className="text-3xl font-extrabold mt-1">${dashTotal.toLocaleString()}</p>
              <div className="mt-3 bg-slate-800 rounded-xl px-3 py-2 text-xs">
                {categoryBreakdown[0] ? (
                  <>最高消費類別：<strong className="text-amber-300">{categoryBreakdown[0][0]}</strong> (${categoryBreakdown[0][1].toLocaleString()})</>
                ) : (
                  '暫無數據'
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
              <h2 className="text-sm font-bold text-slate-800">分類消費排行 (由高至低)</h2>
              {categoryBreakdown.length === 0 ? (
                <p className="text-xs text-slate-400">本月暫無消費紀錄</p>
              ) : (
                categoryBreakdown.map(([cat, amt]) => {
                  const pct = dashTotal > 0 ? Math.round((amt / dashTotal) * 100) : 0;
                  return (
                    <div key={cat} className="space-y-1">
                      <div className="flex justify-between text-xs font-semibold">
                        <span>{cat}</span>
                        <span>${amt.toLocaleString()} ({pct}%)</span>
                      </div>
                      <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                        <div className="bg-blue-600 h-2.5 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 3: HR CLAIM & TEMPLATE */}
        {activeTab === 'claim' && (
          <div className="p-4 space-y-4">
            <div className="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
              <div className="flex justify-between items-center">
                <h2 className="text-sm font-bold">1. HR 報銷設定 ({selectedMonth})</h2>
                <span className="bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full text-[11px] font-bold">
                  {workReceipts.length} 筆 Work
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">報銷月份</label>
                  <input type="month" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} className="w-full border rounded-xl px-2.5 py-2 font-semibold" />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">員工姓名</label>
                  <input type="text" value={EMPLOYEE_NAME} readOnly className="w-full border rounded-xl px-2.5 py-2 font-semibold" />
                </div>
              </div>
              <button onClick={exportPDF} disabled={!workReceipts.length || isExportingPDF} className="w-full bg-indigo-600 text-white py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                <FileDown className="w-4 h-4" /> 下載 A4 HR Claim PDF
              </button>
            </div>

            <div className="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
              <h2 className="text-sm font-bold">2. 公司 Excel 範本自動填入 (.xlsx)</h2>
              <label className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-50/60 py-2.5 text-xs font-semibold text-emerald-700 cursor-pointer">
                <Upload className="w-4 h-4" />
                <span>{templateFileName || '已使用公司範本 · 選擇其他 .xlsx'}</span>
                <input type="file" accept=".xlsx" onChange={handleTemplateUpload} className="hidden" />
              </label>

              {sheetNames.length > 0 && (
                <div className="bg-slate-50 rounded-xl p-3 border text-xs space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-500">工作表</label>
                      <select value={selectedSheet} onChange={(e) => setSelectedSheet(e.target.value)} className="w-full border rounded-lg px-2 py-1 bg-white">
                        {sheetNames.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-500">資料起始行</label>
                      <input type="number" value={startRow} onChange={(e) => setStartRow(Number(e.target.value))} className="w-full border rounded-lg px-2 py-1 bg-white" />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      ['ref', '序號欄'],
                      ['date', '日期欄'],
                      ['cat', 'Project欄'],
                      ['merchant', '商戶欄'],
                      ['amount', '金額欄'],
                      ['notes', '人名欄'],
                    ].map(([k, lbl]) => (
                      <div key={k}>
                        <label className="text-[10px] text-slate-500">{lbl}</label>
                        <input
                          value={colMap[k]}
                          onChange={(e) => setColMap({ ...colMap, [k]: e.target.value.toUpperCase() })}
                          className="w-full border rounded px-2 py-1 text-center uppercase font-bold"
                        />
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-[11px]">
                    <input type="checkbox" checked={clearOldRows} onChange={(e) => setClearOldRows(e.target.checked)} />
                    <span>清除範本舊資料並自動收起多餘吉行 (保留 Total)</span>
                  </label>
                  {detectedHint && <p className="text-[10px] text-emerald-700 font-medium">{detectedHint}</p>}
                </div>
              )}

              <button onClick={exportExcel} disabled={!workReceipts.length} className="w-full bg-emerald-600 text-white py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                <FileSpreadsheet className="w-4 h-4" /> 填入範本並下載 Excel (.xlsx)
              </button>
            </div>

            <div className="bg-white rounded-2xl p-4 border border-slate-200 space-y-2">
              <h2 className="text-sm font-bold">3. Wallet 本機交易</h2>
              <p className="text-xs text-slate-600">揀「我的 iPhone」嘅交易紀錄，全部先入 Personal。已轉 Work 嘅交易亦會略過。</p>
              <label className="block rounded-xl bg-slate-900 px-3 py-3 text-center text-xs font-bold text-white cursor-pointer focus-within:ring-2">
                匯入本機交易
                <input type="file" accept=".txt,text/plain" onChange={importWallet} className="sr-only" />
              </label>
              <details className="text-xs text-slate-600">
                <summary>iPhone 捷徑檔案格式</summary>
                <p className="mt-2">每次拍卡加入一行：時間|港幣金額|商戶。時間用 yyyy-MM-dd&apos;T&apos;HH:mm:ss.SSS。例：2026-12-31T18:25:04.123|42.50|Cafe</p>
              </details>
            </div>
          </div>
        )}

        {/* Bottom Navigation */}
        <nav className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-white/95 backdrop-blur border-t border-slate-200 px-6 py-2 flex justify-around z-30">
          {[
            ['expenses', '單據', Receipt],
            ['dashboard', '分析', BarChart3],
            ['claim', 'HR 報銷', Briefcase],
          ].map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex flex-col items-center gap-0.5 ${activeTab === id ? 'text-blue-600 font-bold' : 'text-slate-400'}`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px]">{label}</span>
            </button>
          ))}
        </nav>
      </div>

      {/* Hidden PDF Table (Strictly Work Items) */}
      <div ref={pdfContainerRef} style={{ position: 'absolute', left: '-9999px', top: 0, width: '1000px', background: 'white', padding: '20px' }}>
        <h1 style={{ fontSize: '26px', fontWeight: 'bold', marginBottom: '5px', color: '#1f2937' }}>月結單據總表 ({selectedMonth})</h1>
        <p style={{ fontSize: '14px', color: '#4b5563', marginBottom: '16px' }}>員工: {EMPLOYEE_NAME} | 建立日期: {new Date().toISOString().split('T')[0]}</p>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
          <thead>
            <tr style={{ backgroundColor: '#2563eb', color: 'white' }}>
              <th style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'left' }}>序號</th>
              <th style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'left' }}>日期</th>
              <th style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'left' }}>Project</th>
              <th style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'left' }}>種類</th>
              <th style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'left' }}>商家</th>
              <th style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'right' }}>金額</th>
            </tr>
          </thead>
          <tbody>
            {workReceipts.map((r, i) => (
              <tr key={r.id} style={{ backgroundColor: i % 2 === 0 ? '#ffffff' : '#f9fafb' }}>
                <td style={{ padding: '10px', border: '1px solid #e5e7eb' }}>{i + 1}</td>
                <td style={{ padding: '10px', border: '1px solid #e5e7eb' }}>{r.date}</td>
                <td style={{ padding: '10px', border: '1px solid #e5e7eb', color: '#2563eb' }}>{r.project || '-'}</td>
                <td style={{ padding: '10px', border: '1px solid #e5e7eb', color: '#4f46e5' }}>{r.scope === 'WORK' ? claimCategory(r.category) : r.category}</td>
                <td style={{ padding: '10px', border: '1px solid #e5e7eb' }}>{r.merchant}</td>
                <td style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'right', fontWeight: 'bold' }}>${Number(r.amount).toLocaleString()}</td>
              </tr>
            ))}
            <tr>
              <td colSpan="5" style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'right', fontWeight: 'bold', backgroundColor: '#f3f4f6' }}>總計 (HKD)</td>
              <td style={{ padding: '10px', border: '1px solid #e5e7eb', textAlign: 'right', fontWeight: 'bold', color: '#2563eb', backgroundColor: '#f3f4f6' }}>${workTotal.toLocaleString()}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Edit / Add Modal */}
      {editModal.isOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-blue-600 p-4 text-white flex justify-between items-center">
              <h3 className="font-bold flex items-center gap-2"><Edit size={18} /> {editModal.isNew ? '新增單據' : '修改資料'}</h3>
              <button onClick={() => setEditModal({ isOpen: false, isNew: false, data: {} })} className="text-xl">&times;</button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-600 mb-1">日期</label>
                  <input type="date" value={editModal.data.date || ''} onChange={(e) => setEditModal({ ...editModal, data: { ...editModal.data, date: e.target.value } })} className="w-full border rounded-xl p-2" />
                </div>
                <div>
                  <label className="block text-gray-600 mb-1">金額</label>
                  <input type="number" step="0.01" value={editModal.data.amount || ''} onChange={(e) => setEditModal({ ...editModal, data: { ...editModal.data, amount: Number(e.target.value) } })} className="w-full border rounded-xl p-2" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-600 mb-1">歸屬 (Scope)</label>
                  <select value={editModal.data.scope || 'WORK'} onChange={(e) => setEditModal({ ...editModal, data: { ...editModal.data, scope: e.target.value } })} className="w-full border rounded-xl p-2 bg-white font-semibold">
                    <option value="WORK">Work (公司報銷)</option>
                    <option value="PERSONAL">Personal (私人)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-indigo-600 font-semibold mb-1">種類</label>
                  <input type="text" value={editModal.data.category || ''} onChange={(e) => setEditModal({ ...editModal, data: { ...editModal.data, category: e.target.value } })} className="w-full border border-indigo-200 rounded-xl p-2" />
                </div>
              </div>
              <div>
                <label className="block text-blue-600 font-semibold mb-1">Project</label>
                <input type="text" value={editModal.data.project || ''} onChange={(e) => setEditModal({ ...editModal, data: { ...editModal.data, project: e.target.value } })} className="w-full border border-blue-200 rounded-xl p-2" />
              </div>
              <div>
                <label className="block text-gray-600 mb-1">商家</label>
                <input type="text" value={editModal.data.merchant || ''} onChange={(e) => setEditModal({ ...editModal, data: { ...editModal.data, merchant: e.target.value } })} className="w-full border rounded-xl p-2" />
              </div>
            </div>
            <div className="bg-gray-50 p-4 flex gap-3 justify-end text-xs">
              <button onClick={() => setEditModal({ isOpen: false, isNew: false, data: {} })} className="px-4 py-2 rounded-xl border">取消</button>
              <button
                onClick={async () => {
                  const next = editModal.isNew
                    ? [...receipts, editModal.data]
                    : receipts.map((r) => (r.id === editModal.data.id ? editModal.data : r));
                  await saveData(next);
                  setEditModal({ isOpen: false, isNew: false, data: {} });
                  showMessage('success', '✅ 資料已儲存');
                }}
                className="bg-blue-600 text-white px-6 py-2 rounded-xl font-bold"
              >
                儲存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clear Month Modal */}
      {clearModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 text-center">
            <h3 className="text-lg font-bold text-red-600 mb-2">清除 {selectedMonth} 單據？</h3>
            <p className="text-gray-600 text-xs mb-5">資料將無法復原，請確認已匯出 PDF/Excel。</p>
            <div className="flex gap-3">
              <button onClick={() => setClearModalOpen(false)} className="flex-1 bg-gray-100 py-2.5 rounded-xl text-xs font-semibold">取消</button>
              <button
                onClick={async () => {
                  await saveData(receipts.filter((r) => !r.date.startsWith(selectedMonth)));
                  setClearModalOpen(false);
                  showMessage('success', `已清空 ${selectedMonth} 資料`);
                }}
                className="flex-1 bg-red-600 text-white py-2.5 rounded-xl text-xs font-bold"
              >
                確認清除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      {imageModal.isOpen && (
        <div className="fixed inset-0 bg-black/80 z-[60] flex items-center justify-center p-4">
          <button onClick={() => setImageModal({ isOpen: false, src: '' })} className="absolute top-4 right-4 text-white text-3xl">&times;</button>
          <img src={imageModal.src} className="max-w-full max-h-[90vh] object-contain rounded" alt="preview" />
        </div>
      )}
    </div>
  );
}