/**
 * Padlet 個人塗鴉牆 & 後臺管理系統 - Google Apps Script 後端 (資料庫 + Google Drive 圖片與影片儲存)
 *
 * 【安裝與部署步驟】
 * 1. 建立一個新的 Google 試算表 (Google Sheet)。
 * 2. 點選上方選單「擴充功能」>「Apps Script」。
 * 3. 將此檔案的所有程式碼貼上並取代原本的 Code.gs 內容，按 Ctrl+S 儲存。
 * 4. (選填) 可在下方 DEFAULT_ADMIN_PIN 設定雲端管理員密碼 (預設 "1234")。
 * 5. 點選右上角「部署」>「新增部署作業」(若已部署過，點選「管理部署作業」> 編輯 > 版本選「新版本」)：
 *    - 選取類型：「網頁應用程式 (Web App)」
 *    - 執行身分：「我 (Me)」
 *    - 誰可以存取：「所有人 (Anyone)」
 * 6. 點選「部署」，複製產生的「網頁應用程式網址 (Web App URL)」。
 */

const SHEET_NAME = 'Posts';
const SETTINGS_SHEET_NAME = 'Settings';
const DRIVE_FOLDER_ID = ''; // 可填入特定 Google Drive 資料夾 ID，留空則自動建立
const AUTO_FOLDER_NAME = 'Padlet_塗鴉牆媒體庫';
const DEFAULT_ADMIN_PIN = '1234'; // 預設管理員密碼，會寫入 Google Sheet Settings 工作表 adminPin 欄位
const SCRIPT_VERSION = '3.2'; // v3.2: 強化防他人刪除保護(ownerToken + adminPin)、Google Sheet 密碼驗證、500MB 影片直傳

/**
 * 取得或初始化貼文資料表
 */
function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    const headers = [
      'id',
      'author',
      'title',
      'content',
      'imageUrl',
      'linkUrl',
      'linkTitle',
      'color',
      'category',
      'likes',
      'pinned',
      'commentsJson',
      'createdAt',
      'status',    // 'approved' | 'pending' | 'hidden'
      'videoUrl',  // 影片連結或 Google Drive 預覽嵌入網址
      'ownerToken' // 原發文者私密驗證碼 (不回傳給前端，防止他人刪除貼文)
    ];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#f3f4f6');
  } else {
    // 確保第 14 欄 status、第 15 欄 videoUrl、第 16 欄 ownerToken 存在 (向下相容舊版試算表)
    const lastCol = sheet.getLastColumn();
    if (lastCol < 14) {
      sheet.getRange(1, 14).setValue('status').setFontWeight('bold').setBackground('#f3f4f6');
    }
    if (lastCol < 15) {
      sheet.getRange(1, 15).setValue('videoUrl').setFontWeight('bold').setBackground('#f3f4f6');
    }
    if (lastCol < 16) {
      sheet.getRange(1, 16).setValue('ownerToken').setFontWeight('bold').setBackground('#f3f4f6');
    }
  }
  return sheet;
}

/**
 * 取得或初始化牆面全域設定表 (Settings)
 */
function getOrCreateSettingsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SETTINGS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SETTINGS_SHEET_NAME);
    const defaultSettings = [
      ['key', 'value'],
      ['boardTitle', '我的個人靈感塗鴉牆'],
      ['boardSubtitle', '隨時記錄靈感、分享圖片、影片與生命教育月未來信'],
      ['boardBg', 'bg-cork'],
      ['requireApproval', 'false'],
      ['allowPosting', 'true'],
      ['allowComments', 'true'],
      ['announcement', ''],
      ['adminPin', DEFAULT_ADMIN_PIN]
    ];
    sheet.getRange(1, 1, defaultSettings.length, 2).setValues(defaultSettings);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#f3f4f6');
  }
  return sheet;
}

function getBoardSettings() {
  const sheet = getOrCreateSettingsSheet();
  const lastRow = sheet.getLastRow();
  const settings = {
    boardTitle: '我的個人靈感塗鴉牆',
    boardSubtitle: '隨時記錄靈感、分享圖片、影片與生命教育月未來信',
    boardBg: 'bg-cork',
    requireApproval: false,
    allowPosting: true,
    allowComments: true,
    announcement: ''
  };
  if (lastRow <= 1) return settings;
  const rows = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
  for (let i = 0; i < rows.length; i++) {
    const k = String(rows[i][0]);
    const v = rows[i][1];
    if (k === 'adminPin') continue;
    if (k === 'requireApproval' || k === 'allowPosting' || k === 'allowComments') {
      settings[k] = (v === true || v === 'true' || v === 'TRUE');
    } else if (k) {
      settings[k] = String(v || '');
    }
  }
  return settings;
}

function saveBoardSettings(newSettings) {
  const sheet = getOrCreateSettingsSheet();
  const lastRow = sheet.getLastRow();
  const rows = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 2).getValues() : [];
  const keyRowMap = {};
  for (let i = 0; i < rows.length; i++) {
    keyRowMap[String(rows[i][0])] = i + 2;
  }

  const keys = Object.keys(newSettings);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = String(newSettings[k]);
    if (keyRowMap[k]) {
      const cell = sheet.getRange(keyRowMap[k], 2);
      if (k === 'adminPin') cell.setNumberFormat('@');
      cell.setValue(v);
    } else {
      sheet.appendRow([k, v]);
      if (k === 'adminPin') {
        const newRow = sheet.getLastRow();
        sheet.getRange(newRow, 2).setNumberFormat('@').setValue(v);
      }
    }
  }
  return getBoardSettings();
}

/**
 * 從 Google Sheet 的 Settings 工作表讀取管理員密碼 (adminPin)
 */
function getAdminPinFromSheet() {
  const sheet = getOrCreateSettingsSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const rows = sheet.getRange(2, 1, lastRow - 1, 2).getDisplayValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === 'adminPin') {
        const pin = String(rows[i][1] || '').trim();
        if (pin !== '') return pin;
      }
    }
  }
  // 若試算表中尚未建立 adminPin 列，自動補上預設值
  sheet.appendRow(['adminPin', DEFAULT_ADMIN_PIN]);
  sheet.getRange(sheet.getLastRow(), 2).setNumberFormat('@').setValue(DEFAULT_ADMIN_PIN);
  return DEFAULT_ADMIN_PIN;
}

function isValidAdminPin(pin) {
  const input = String(pin || '').trim();
  if (!input) return false;
  return input === getAdminPinFromSheet();
}

/**
 * 取得或建立存放圖片與影片的 Google Drive 資料夾
 */
function getUploadFolder() {
  if (DRIVE_FOLDER_ID) {
    try {
      return DriveApp.getFolderById(DRIVE_FOLDER_ID);
    } catch (e) {}
  }
  // 優先相容舊資料夾名稱，若無則使用新名稱
  const legacyFolders = DriveApp.getFoldersByName('Padlet_塗鴉牆圖片');
  if (legacyFolders.hasNext()) {
    return legacyFolders.next();
  }
  const folders = DriveApp.getFoldersByName(AUTO_FOLDER_NAME);
  if (folders.hasNext()) {
    return folders.next();
  }
  const folder = DriveApp.createFolder(AUTO_FOLDER_NAME);
  folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return folder;
}

/**
 * 將 Base64 圖片或影片儲存至 Google Drive 並回傳公開顯示/嵌入網址
 */
function saveBase64MediaToDrive(base64Data, fileName, mimeType) {
  if (!base64Data) return '';
  if (base64Data.indexOf('http://') === 0 || base64Data.indexOf('https://') === 0) {
    return base64Data;
  }

  let rawBase64 = base64Data;
  let detectedMime = mimeType || 'image/jpeg';

  if (base64Data.indexOf('base64,') !== -1) {
    const parts = base64Data.split('base64,');
    const header = parts[0];
    rawBase64 = parts[1];
    const mimeMatch = header.match(/data:([^;]+);/);
    if (mimeMatch && mimeMatch[1]) {
      detectedMime = mimeMatch[1];
    }
  }

  const isVideo = detectedMime.indexOf('video/') === 0;
  const decoded = Utilities.base64Decode(rawBase64);
  const defaultExt = isVideo ? '.mp4' : '.jpg';
  const safeName = fileName || ('padlet_' + (isVideo ? 'vid_' : 'img_') + new Date().getTime() + defaultExt);
  const blob = Utilities.newBlob(decoded, detectedMime, safeName);

  const folder = getUploadFolder();
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  if (isVideo) {
    // 影片使用 Google Drive 官方嵌入播放網址
    return 'https://drive.google.com/file/d/' + file.getId() + '/preview';
  }
  return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1200';
}

function saveBase64ImageToDrive(base64Data, fileName, mimeType) {
  return saveBase64MediaToDrive(base64Data, fileName, mimeType);
}

/**
 * 處理 GET 請求：讀取所有塗鴉牆貼文與牆面設定
 */
function doGet(e) {
  try {
    const sheet = getOrCreateSheet();
    const settings = getBoardSettings();
    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) {
      return jsonResponse({ status: 'ok', version: SCRIPT_VERSION, posts: [], settings: settings });
    }

    const numCols = Math.max(15, sheet.getLastColumn());
    const data = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
    const posts = [];

    for (let i = 0; i < data.length; i++) {
      const row = data[i];
      if (!row[0]) continue;
      let comments = [];
      try {
        comments = row[11] ? JSON.parse(row[11]) : [];
      } catch (err) {
        comments = [];
      }
      posts.push({
        id: String(row[0]),
        author: String(row[1] || '匿名訪客'),
        title: String(row[2] || ''),
        content: String(row[3] || ''),
        imageUrl: String(row[4] || ''),
        linkUrl: String(row[5] || ''),
        linkTitle: String(row[6] || ''),
        color: String(row[7] || 'white'),
        category: String(row[8] || '靈感筆記'),
        likes: Number(row[9] || 0),
        pinned: row[10] === true || row[10] === 'TRUE' || row[10] === 'true',
        comments: comments,
        createdAt: String(row[12] || new Date().toISOString()),
        status: String(row[13] || 'approved'),
        videoUrl: String(row[14] || '')
      });
    }

    posts.sort(function(a, b) {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    return jsonResponse({ status: 'ok', version: SCRIPT_VERSION, posts: posts, settings: settings });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.toString() });
  }
}

/**
 * 處理 POST 請求：前台與後臺管理操作
 */
function doPost(e) {
  try {
    const rawBody = e.postData && e.postData.contents ? e.postData.contents : '{}';
    const payload = JSON.parse(rawBody);
    const action = payload.action || 'create';
    const sheet = getOrCreateSheet();
    const settings = getBoardSettings();

    // 驗證後臺管理員密碼 (直接與 Google Sheet Settings 工作表的 adminPin 欄位比對)
    if (action === 'verify_admin_pin') {
      const inputPin = String(payload.pin || '').trim();
      const storedPin = getAdminPinFromSheet();
      const isValid = inputPin !== '' && inputPin === storedPin;
      return jsonResponse({ status: 'ok', valid: isValid, version: SCRIPT_VERSION });
    }

    // 0. 初始化 Google Drive 大檔續傳工作階段 (支援最高 500MB 影片由瀏覽器分塊直傳 Google Drive)
    if (action === 'init_resumable_upload') {
      const folder = getUploadFolder();
      const safeName = payload.fileName || ('padlet_vid_' + new Date().getTime() + '.mp4');
      const mimeType = payload.mimeType || 'video/mp4';
      const fileSize = Number(payload.fileSize || 0);
      const origin = String(payload.origin || '');

      const headers = {
        'Authorization': 'Bearer ' + ScriptApp.getOAuthToken(),
        'X-Upload-Content-Type': mimeType
      };
      if (fileSize > 0) {
        headers['X-Upload-Content-Length'] = String(fileSize);
      }
      if (origin && (origin.indexOf('http://') === 0 || origin.indexOf('https://') === 0)) {
        headers['Origin'] = origin;
      }

      const initRes = UrlFetchApp.fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable',
        {
          method: 'post',
          contentType: 'application/json; charset=UTF-8',
          headers: headers,
          payload: JSON.stringify({
            name: safeName,
            mimeType: mimeType,
            parents: [folder.getId()]
          }),
          muteHttpExceptions: true
        }
      );

      const code = initRes.getResponseCode();
      const resHeaders = initRes.getAllHeaders();
      const uploadUrl = resHeaders['Location'] || resHeaders['location'] || '';

      if (code >= 200 && code < 300 && uploadUrl) {
        return jsonResponse({ status: 'ok', uploadUrl: uploadUrl });
      }
      return jsonResponse({
        status: 'error',
        message: '初始化 Google Drive 影片續傳失敗 (HTTP ' + code + '): ' + initRes.getContentText()
      });
    }

    // 1. 新增貼文 (支援圖片與最高 100MB 影片上傳)
    if (action === 'create') {
      const id = payload.id || ('post_' + new Date().getTime() + '_' + Math.floor(Math.random() * 1000));
      let imageUrl = payload.imageUrl || '';
      let videoUrl = payload.videoUrl || '';

      // 若是透過 100MB 續傳直傳至 Google Drive 的影片，設定公開檢視權限並產生嵌入播放網址
      if (payload.driveVideoFileId) {
        try {
          const uploadedFile = DriveApp.getFileById(String(payload.driveVideoFileId));
          uploadedFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        } catch (permErr) {}
        videoUrl = 'https://drive.google.com/file/d/' + String(payload.driveVideoFileId) + '/preview';
      } else if (payload.videoBase64) {
        // 小型影片 Base64 上傳向下相容
        videoUrl = saveBase64MediaToDrive(
          payload.videoBase64,
          payload.videoName,
          payload.videoMimeType || 'video/mp4'
        );
      }

      // 若有上傳圖片檔案（排除向下相容的 videoFallback），存入 Google Drive
      if (payload.imageBase64 && !payload.isVideoFallback) {
        imageUrl = saveBase64MediaToDrive(
          payload.imageBase64,
          payload.imageName,
          payload.imageMimeType || 'image/jpeg'
        );
      } else if (payload.isVideoFallback) {
        imageUrl = '';
      }

      const initialStatus = payload.status || (settings.requireApproval ? 'pending' : 'approved');
      const now = payload.createdAt || new Date().toISOString();
      const newPost = {
        id: id,
        author: payload.author || '匿名訪客',
        title: payload.title || '',
        content: payload.content || '',
        imageUrl: imageUrl,
        linkUrl: payload.linkUrl || '',
        linkTitle: payload.linkTitle || '',
        color: payload.color || 'white',
        category: payload.category || '靈感筆記',
        likes: Number(payload.likes || 0),
        pinned: Boolean(payload.pinned),
        comments: Array.isArray(payload.comments) ? payload.comments : [],
        createdAt: now,
        status: initialStatus,
        videoUrl: videoUrl
      };

      sheet.appendRow([
        newPost.id,
        newPost.author,
        newPost.title,
        newPost.content,
        newPost.imageUrl,
        newPost.linkUrl,
        newPost.linkTitle,
        newPost.color,
        newPost.category,
        newPost.likes,
        newPost.pinned,
        JSON.stringify(newPost.comments),
        newPost.createdAt,
        newPost.status,
        newPost.videoUrl,
        String(payload.ownerToken || '')
      ]);

      return jsonResponse({ status: 'ok', post: newPost });
    }

    // 2. 後臺儲存牆面全域設定 (僅管理員可操作)
    if (action === 'save_settings') {
      if (!isValidAdminPin(payload.adminPin)) {
        return jsonResponse({ status: 'error', message: '權限不足：僅管理員可修改牆面設定' });
      }
      const settingsToSave = payload.settings || {};
      if (payload.bannerImageBase64) {
        const uploadedBannerUrl = saveBase64MediaToDrive(
          payload.bannerImageBase64,
          payload.bannerImageName || ('padlet_banner_' + new Date().getTime() + '.jpg'),
          payload.bannerImageMimeType || 'image/jpeg'
        );
        if (uploadedBannerUrl) {
          // 廣告牆使用高解析度 1600px
          settingsToSave.bannerImageUrl = uploadedBannerUrl.replace('sz=w1200', 'sz=w1600');
        }
      }
      const updated = saveBoardSettings(settingsToSave);
      return jsonResponse({ status: 'ok', settings: updated });
    }

    // 3. 後臺批次刪除貼文 (僅管理員可操作)
    if (action === 'batch_delete') {
      if (!isValidAdminPin(payload.adminPin)) {
        return jsonResponse({ status: 'error', message: '權限不足：僅管理員可批次刪除貼文' });
      }
      const idsToDelete = Array.isArray(payload.ids) ? payload.ids.map(String) : [];
      const lastRow = sheet.getLastRow();
      let deletedCount = 0;
      if (lastRow > 1 && idsToDelete.length > 0) {
        const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
        for (let i = ids.length - 1; i >= 0; i--) {
          if (idsToDelete.indexOf(String(ids[i][0])) !== -1) {
            sheet.deleteRow(i + 2);
            deletedCount++;
          }
        }
      }
      return jsonResponse({ status: 'ok', deletedCount: deletedCount });
    }

    // 4. 後臺批次更新狀態 (僅管理員可操作)
    if (action === 'batch_status') {
      if (!isValidAdminPin(payload.adminPin)) {
        return jsonResponse({ status: 'error', message: '權限不足：僅管理員可變更貼文狀態' });
      }
      const idsToUpdate = Array.isArray(payload.ids) ? payload.ids.map(String) : [];
      const targetStatus = payload.status || 'approved';
      const lastRow = sheet.getLastRow();
      let updatedCount = 0;
      if (lastRow > 1 && idsToUpdate.length > 0) {
        const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
        for (let i = 0; i < ids.length; i++) {
          if (idsToUpdate.indexOf(String(ids[i][0])) !== -1) {
            sheet.getRange(i + 2, 14).setValue(targetStatus);
            updatedCount++;
          }
        }
      }
      return jsonResponse({ status: 'ok', updatedCount: updatedCount });
    }

    // 單筆操作：尋找目標列
    const targetId = String(payload.id || '');
    const rowIndex = findRowById(sheet, targetId);
    if (rowIndex === -1) {
      return jsonResponse({ status: 'error', message: '找不到該貼文 ID: ' + targetId });
    }

    // 5. 後臺完整編輯貼文 (僅管理員可操作)
    if (action === 'update') {
      if (!isValidAdminPin(payload.adminPin)) {
        return jsonResponse({ status: 'error', message: '權限不足：僅管理員可編輯他人貼文' });
      }
      let imageUrl = payload.imageUrl !== undefined ? payload.imageUrl : sheet.getRange(rowIndex, 5).getValue();
      let videoUrl = payload.videoUrl !== undefined ? payload.videoUrl : sheet.getRange(rowIndex, 15).getValue();

      if (payload.videoBase64) {
        videoUrl = saveBase64MediaToDrive(payload.videoBase64, payload.videoName, payload.videoMimeType || 'video/mp4');
      }
      if (payload.imageBase64 && !payload.isVideoFallback) {
        imageUrl = saveBase64MediaToDrive(payload.imageBase64, payload.imageName, payload.imageMimeType || 'image/jpeg');
      }

      if (payload.author !== undefined) sheet.getRange(rowIndex, 2).setValue(payload.author);
      if (payload.title !== undefined) sheet.getRange(rowIndex, 3).setValue(payload.title);
      if (payload.content !== undefined) sheet.getRange(rowIndex, 4).setValue(payload.content);
      sheet.getRange(rowIndex, 5).setValue(imageUrl);
      if (payload.linkUrl !== undefined) sheet.getRange(rowIndex, 6).setValue(payload.linkUrl);
      if (payload.linkTitle !== undefined) sheet.getRange(rowIndex, 7).setValue(payload.linkTitle);
      if (payload.color !== undefined) sheet.getRange(rowIndex, 8).setValue(payload.color);
      if (payload.category !== undefined) sheet.getRange(rowIndex, 9).setValue(payload.category);
      if (payload.likes !== undefined) sheet.getRange(rowIndex, 10).setValue(Number(payload.likes));
      if (payload.pinned !== undefined) sheet.getRange(rowIndex, 11).setValue(Boolean(payload.pinned));
      if (payload.comments !== undefined) sheet.getRange(rowIndex, 12).setValue(JSON.stringify(payload.comments));
      if (payload.status !== undefined) sheet.getRange(rowIndex, 14).setValue(payload.status);
      sheet.getRange(rowIndex, 15).setValue(videoUrl);

      return jsonResponse({ status: 'ok', id: targetId, imageUrl: imageUrl, videoUrl: videoUrl });
    }

    // 6. 後臺刪除單則留言 (僅管理員可操作)
    if (action === 'delete_comment') {
      if (!isValidAdminPin(payload.adminPin)) {
        return jsonResponse({ status: 'error', message: '權限不足：僅管理員可刪除留言' });
      }
      const commentId = String(payload.commentId || '');
      const rawComments = sheet.getRange(rowIndex, 12).getValue();
      let comments = [];
      try {
        comments = rawComments ? JSON.parse(rawComments) : [];
      } catch (err) {
        comments = [];
      }
      comments = comments.filter(function(c) { return String(c.id) !== commentId; });
      sheet.getRange(rowIndex, 12).setValue(JSON.stringify(comments));
      return jsonResponse({ status: 'ok', id: targetId, comments: comments });
    }

    if (action === 'like') {
      const currentLikes = Number(sheet.getRange(rowIndex, 10).getValue() || 0);
      const nextLikes = currentLikes + 1;
      sheet.getRange(rowIndex, 10).setValue(nextLikes);
      return jsonResponse({ status: 'ok', id: targetId, likes: nextLikes });
    }

    if (action === 'pin') {
      if (!isValidAdminPin(payload.adminPin)) {
        return jsonResponse({ status: 'error', message: '權限不足：僅管理員可置頂貼文' });
      }
      const currentPin = sheet.getRange(rowIndex, 11).getValue();
      const isPinned = currentPin === true || currentPin === 'TRUE' || currentPin === 'true';
      const nextPin = !isPinned;
      sheet.getRange(rowIndex, 11).setValue(nextPin);
      return jsonResponse({ status: 'ok', id: targetId, pinned: nextPin });
    }

    if (action === 'comment') {
      const rawComments = sheet.getRange(rowIndex, 12).getValue();
      let comments = [];
      try {
        comments = rawComments ? JSON.parse(rawComments) : [];
      } catch (err) {
        comments = [];
      }
      const newComment = {
        id: 'c_' + new Date().getTime(),
        author: payload.author || '匿名訪客',
        text: payload.text || '',
        createdAt: new Date().toISOString()
      };
      comments.push(newComment);
      sheet.getRange(rowIndex, 12).setValue(JSON.stringify(comments));
      return jsonResponse({ status: 'ok', id: targetId, comments: comments });
    }

    if (action === 'delete') {
      const storedOwnerToken = String(sheet.getRange(rowIndex, 16).getValue() || '').trim();
      const inputOwnerToken = String(payload.ownerToken || '').trim();
      const isAdmin = isValidAdminPin(payload.adminPin);
      const isOwner = storedOwnerToken !== '' && inputOwnerToken !== '' && inputOwnerToken === storedOwnerToken;

      if (!isAdmin && !isOwner) {
        return jsonResponse({
          status: 'error',
          message: '權限不足：別人無法刪除他人的貼文，僅原發文者本人或管理員可刪除！'
        });
      }
      sheet.deleteRow(rowIndex);
      return jsonResponse({ status: 'ok', id: targetId });
    }

    return jsonResponse({ status: 'error', message: '未知的操作: ' + action });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.toString() });
  }
}

function findRowById(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) {
      return i + 2;
    }
  }
  return -1;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
