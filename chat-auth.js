/* Dr Samah Store — customer accounts and private conversations
   Loaded after the legacy store script. Does not change the live main branch. */
(function () {
  "use strict";
  if (!window.firebase || !window.auth || !window.db) {
    console.error("Customer chat: Firebase is not initialized.");
    return;
  }

  var CHAT_PATH = STORE_DOC_PATH + "/conversations";
  var CUSTOMER_PATH = STORE_DOC_PATH + "/customers";
  var customerChatUnsub = null;
  var customerConversationUnsub = null;
  var adminChatsUnsub = null;
  var adminThreadUnsub = null;
  var adminConversationStatusUnsub = null;
  var activeAdminChatUid = "";
  var adminChatDocs = [];
  var customerChatMessages = [];
  var adminChatMessages = [];
    var customerEditing = false;

  function normalizeDigits(value) {
    return String(value || "")
      .replace(/[٠-٩]/g, function (d) { return String("٠١٢٣٤٥٦٧٨٩".indexOf(d)); })
      .replace(/[۰-۹]/g, function (d) { return String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)); });
  }
  function normalizeCustomerPhone(value) {
    var p = normalizeDigits(value).replace(/\D/g, "");
    if (p.indexOf("00964") === 0) p = p.slice(2);
    if (p.indexOf("964") === 0) return p;
    if (p.indexOf("0") === 0) p = p.slice(1);
    if (p.indexOf("7") === 0) return "964" + p;
    return p;
  }
  function customerAuthEmail(phone) {
    return "u" + phone + "@accounts.drsamahstore.com";
  }
  function showCustomerError(message) {
    var el = document.getElementById("custErr");
    if (el) { el.textContent = message; el.classList.remove("hidden"); }
  }
  function clearCustomerError() {
    var el = document.getElementById("custErr");
    if (el) { el.textContent = ""; el.classList.add("hidden"); }
  }
  function fillCustomerFields(profile) {
    if (!profile) return;
    var pairs = [
      ["custNameInput", profile.name], ["custPhoneInput", profile.phone],
      ["custAddrInput", profile.addr], ["msgName", profile.name],
      ["msgPhone", profile.phone], ["msgAddr", profile.addr],
      ["cName", profile.name], ["cPhone", profile.phone], ["cAddr", profile.addr]
    ];
    pairs.forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (el && pair[1] && (!el.value || pair[0].indexOf("cust") === 0 || pair[0].indexOf("msg") === 0)) el.value = pair[1];
    });
    ["msgProfileName", "msgProfilePhone", "msgProfileAddr"].forEach(function (id, i) {
      var el = document.getElementById(id);
      if (el) el.textContent = [profile.name, profile.phone, profile.addr][i] || "";
    });
  }
  function updateCustomerUi(profile) {
    customer = {
      uid: profile.uid,
      name: profile.name || "",
      phone: profile.phone || "",
      addr: profile.addr || "",
      createdAt: profile.createdAt || Date.now(),
      updatedAt: profile.updatedAt || Date.now()
    };
    writeData("customer", customer);
    fillCustomerFields(customer);
    if (!favsByPhone[customer.phone]) {
      favsByPhone[customer.phone] = [];
      writeData("favsByPhone", favsByPhone);
    }
    syncEntryVisibility();
    refreshAllViews();
    listenCustomerChat();
  }

  async function loadCustomerProfile(user) {
    if (!user || adminOk) return;
    try {
      var snap = await db.doc(CUSTOMER_PATH + "/" + user.uid).get();
      if (!snap.exists) {
        customer = null;
        writeData("customer", null);
        syncEntryVisibility();
        return;
      }
      updateCustomerUi(Object.assign({}, snap.data(), { uid: user.uid }));
    } catch (err) {
      console.error("Customer profile load error:", err);
      showCustomerError("تعذر تحميل بيانات الحساب. تحقق من اتصال الإنترنت وصلاحيات Firebase.");
    }
  }

  var legacyStartCloudListeners = startCloudListeners;
  startCloudListeners = function () {
    legacyStartCloudListeners();
    startConversationListeners();
  };

  function startConversationListeners() {
    if (!auth || !db) return;
    var user = auth.currentUser;
    if (!user) {
      stopCustomerChatListener();
      if (adminChatsUnsub) { adminChatsUnsub(); adminChatsUnsub = null; }
      if (adminThreadUnsub) { adminThreadUnsub(); adminThreadUnsub = null; }
      if (adminConversationStatusUnsub) { adminConversationStatusUnsub(); adminConversationStatusUnsub = null; }
      activeAdminChatUid = "";
      customer = null;
      customerChatMessages = [];
      writeData("customer", null);
      renderChatMessages("customerChatHistory", [], false);
      syncEntryVisibility();
      return;
    }
    if (adminOk) {
      stopCustomerChatListener();
      if (customer && customer.uid) {
        customer = null;
        writeData("customer", null);
        customerChatMessages = [];
      }
      if (!adminChatsUnsub) {
        adminChatsUnsub = db.collection(CHAT_PATH).orderBy("lastMessageAt", "desc").onSnapshot(function (snap) {
          adminChatDocs = [];
          snap.forEach(function (doc) { adminChatDocs.push(Object.assign({ uid: doc.id }, doc.data())); });
          drawAdminConversations();
        }, function (err) { console.error("Admin conversations listener:", err); });
      }
      return;
    }
    if (adminChatsUnsub) { adminChatsUnsub(); adminChatsUnsub = null; }
    if (adminThreadUnsub) { adminThreadUnsub(); adminThreadUnsub = null; }
    if (adminConversationStatusUnsub) { adminConversationStatusUnsub(); adminConversationStatusUnsub = null; }
    activeAdminChatUid = "";
    if (customer && customer.uid && customer.uid !== user.uid) {
      stopCustomerChatListener();
      customer = null;
      customerChatMessages = [];
      writeData("customer", null);
      renderChatMessages("customerChatHistory", [], false);
      syncEntryVisibility();
    }
    if (customer && customer.uid === user.uid) listenCustomerChat();
  }

  function updateCustomerChatBadge(unread) {
    var nav = Array.prototype.find.call(document.querySelectorAll(".bottom-nav-item"), function (item) {
      return item.textContent.indexOf("حسابي") !== -1;
    });
    if (!nav) return;
    var badge = document.getElementById("customerChatUnreadBadge");
    if (!badge) {
      badge = document.createElement("span");
      badge.id = "customerChatUnreadBadge";
      badge.style.cssText = "display:none;position:absolute;top:1px;right:calc(50% - 22px);min-width:8px;height:8px;border-radius:20px;background:#d9534f;border:2px solid #fffdf9";
      nav.style.position = "relative";
      nav.appendChild(badge);
    }
    badge.style.display = unread ? "block" : "none";
    badge.title = unread ? "لديك رد جديد من المتجر" : "";
  }

  function stopCustomerChatListener() {
    if (customerChatUnsub) { customerChatUnsub(); customerChatUnsub = null; }
    if (customerConversationUnsub) { customerConversationUnsub(); customerConversationUnsub = null; }
    updateCustomerChatBadge(false);
  }
  function listenCustomerChat() {
    if (!auth || !auth.currentUser || !customer || !customer.uid || !db) return;
    if (auth.currentUser.uid !== customer.uid) return;
    stopCustomerChatListener();
    var ref = db.collection(CHAT_PATH).doc(customer.uid);
    if (customerConversationUnsub) customerConversationUnsub();
    customerConversationUnsub = ref.onSnapshot(function (doc) {
      updateCustomerChatBadge(doc.exists && doc.data().customerUnread === true);
    }, function (err) { console.warn("Customer conversation status:", err); });
    customerChatUnsub = ref.collection("messages").orderBy("createdAt", "asc").onSnapshot(function (snap) {
      customerChatMessages = [];
      snap.forEach(function (doc) { customerChatMessages.push(Object.assign({ id: doc.id }, doc.data())); });
      renderChatMessages("customerChatHistory", customerChatMessages, false);
    }, function (err) {
      console.error("Customer chat listener:", err);
      renderChatMessageNotice("customerChatHistory", "تعذر تحميل المحادثة. تحقق من صلاحيات Firestore.");
    });
    ref.get().then(function (doc) {
      if (doc.exists && doc.data().customerUnread === true) ref.update({ customerUnread: false }).catch(function (err) { console.warn(err); });
    }).catch(function (err) { console.warn(err); });
  }

  function renderChatMessageNotice(id, message) {
    var el = document.getElementById(id);
    if (el) el.textContent = message;
  }
  function renderChatMessages(containerId, messages, isAdmin) {
    var box = document.getElementById(containerId);
    if (!box) return;
    box.innerHTML = "";
    if (!messages.length) {
      var empty = document.createElement("div");
      empty.className = "chat-empty-note";
      empty.textContent = "لا توجد رسائل بعد. اكتب رسالتك وابدأ المحادثة.";
      box.appendChild(empty);
      return;
    }
    messages.forEach(function (m) {
      var mine = isAdmin ? m.senderRole === "admin" : m.senderRole === "customer";
      var bubble = document.createElement("div");
      bubble.className = "store-chat-message " + (mine ? "mine" : "theirs");
      var who = document.createElement("div");
      who.className = "store-chat-who";
      who.textContent = m.senderRole === "admin" ? "إدارة المتجر" : (m.name || "الزبون");
      bubble.appendChild(who);
      if (m.text) {
        var body = document.createElement("div");
        body.className = "store-chat-text";
        body.textContent = m.text;
        bubble.appendChild(body);
      }
      if (m.image && /^data:image\/(jpeg|png|webp);base64,/i.test(m.image)) {
        var image = document.createElement("img");
        image.src = m.image;
        image.alt = "صورة ضمن المحادثة";
        image.className = "store-chat-image";
        bubble.appendChild(image);
      }
      var time = document.createElement("small");
      time.className = "store-chat-time";
      time.textContent = m.date || (m.createdAt ? new Date(m.createdAt).toLocaleString("ar-IQ") : "");
      bubble.appendChild(time);
      if (isAdmin && m.senderRole === "customer") {
        var edit = document.createElement("button");
        edit.type = "button";
        edit.className = "btn-light store-chat-edit";
        edit.textContent = "تعديل رسالة الزبون";
        edit.onclick = function () { editCustomerChatMessage(activeAdminChatUid, m); };
        bubble.appendChild(edit);
      }
      box.appendChild(bubble);
    });
    box.scrollTop = box.scrollHeight;
  }

  function setupChatUi() {
    var style = document.createElement("style");
    style.textContent = [
      "#customerChatHistory,#adminChatThread{display:flex;flex-direction:column;gap:8px;max-height:300px;overflow:auto;padding:9px;background:#f7f6f0;border:1px solid #e7e3d8;border-radius:13px;margin:10px 0}",
      ".store-chat-message{max-width:88%;padding:9px 11px;border-radius:13px;border:1px solid #e4e0d5;background:#fff;overflow-wrap:anywhere}",
      ".store-chat-message.mine{align-self:flex-end;background:#edf2e8;border-color:#dce5d2}",
      ".store-chat-message.theirs{align-self:flex-start}",
      ".store-chat-who{font-size:11px;font-weight:800;color:#637050;margin-bottom:4px}",
      ".store-chat-text{font-size:13px;white-space:pre-wrap;line-height:1.7;color:#343a32}",
      ".store-chat-time{display:block;font-size:10px;color:#8b8d84;margin-top:5px}",
      ".store-chat-image{display:block;max-width:190px;max-height:190px;object-fit:contain;border-radius:9px;margin-top:7px}",
      ".store-chat-edit{font-size:10px;padding:5px 8px;margin-top:6px}",
      ".chat-empty-note{font-size:12px;color:#7a7d73;text-align:center;padding:18px 8px}",
      ".admin-conversation-card{display:flex;flex-direction:column;align-items:stretch;text-align:right;width:100%;padding:10px;border:1px solid #e6e2d7;border-radius:12px;background:#fffdf9;margin:6px 0;cursor:pointer}",
      ".admin-conversation-card.active{border-color:#7d8b68;background:#f1f4eb}",
      ".admin-conversation-card strong{color:#3b3e3b}",
      ".admin-conversation-card small{color:#777;font-size:11px}",
      ".admin-chat-actions{display:flex;gap:7px;margin-top:8px;flex-wrap:wrap}"
    ].join("");
    document.head.appendChild(style);

    var talk = document.getElementById("talkSection");
    if (talk && !document.getElementById("customerChatHistory")) {
      var history = document.createElement("div");
      history.id = "customerChatHistory";
      history.setAttribute("aria-live", "polite");
      var textArea = document.getElementById("msgText");
      if (textArea && textArea.parentNode) textArea.parentNode.insertBefore(history, textArea);
    }
    var tab = document.getElementById("tabMsg");
    if (tab && !document.getElementById("adminConversationList")) {
      var wrap = document.createElement("div");
      wrap.id = "adminConversationPanel";
      wrap.style.cssText = "margin:12px 0 18px;padding:12px;border:1px solid #e6e2d7;border-radius:14px;background:#faf9f4";
      wrap.innerHTML = '<h3 style="margin:0 0 8px">محادثات الزبائن المسجلين</h3><div id="adminConversationList"></div><div id="adminChatArea" class="hidden" style="margin-top:12px"><div id="adminChatTitle" style="font-weight:800;color:#526044"></div><div id="adminChatStatus" style="font-size:11px;color:#777;margin:5px 0"></div><div id="adminChatThread"></div><textarea id="adminReplyText" class="field" rows="2" placeholder="اكتب ردك للزبون..."></textarea><div class="admin-chat-actions"><button type="button" class="btn-purple" id="adminSendReply">إرسال الرد</button><button type="button" class="btn-light" id="adminEndChat">إنهاء المحادثة</button><button type="button" class="btn-danger" id="adminDeleteChat">حذف الرسائل</button><button type="button" class="btn-light" id="adminCloseChat">إغلاق النافذة</button></div></div>';
      var legacyList = document.getElementById("adminMsgList");
      if (legacyList && legacyList.parentNode) legacyList.parentNode.insertBefore(wrap, legacyList);
      document.getElementById("adminSendReply").onclick = sendAdminChatReply;
      document.getElementById("adminCloseChat").onclick = function () {
        activeAdminChatUid = "";
        if (adminThreadUnsub) { adminThreadUnsub(); adminThreadUnsub = null; }
        if (adminConversationStatusUnsub) { adminConversationStatusUnsub(); adminConversationStatusUnsub = null; }
        document.getElementById("adminChatArea").classList.add("hidden");
      };
      document.getElementById("adminEndChat").onclick = endAdminConversation;
      document.getElementById("adminDeleteChat").onclick = deleteAdminConversationMessages;
    }
  }

  function drawAdminConversations() {
    var list = document.getElementById("adminConversationList");
    if (!list) return;
    list.innerHTML = "";
    if (!adminChatDocs.length) {
      list.textContent = "لا توجد محادثات مسجلة حالياً.";
      return;
    }
    adminChatDocs.forEach(function (c) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "admin-conversation-card" + (activeAdminChatUid === c.uid ? " active" : "");
      var title = document.createElement("strong");
      title.textContent = (c.customerName || "زبون") + " — " + (c.customerPhone || "");
      var preview = document.createElement("span");
      preview.textContent = c.lastMessage || "محادثة جديدة";
      var meta = document.createElement("small");
      meta.textContent = (c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleString("ar-IQ") : "") + (c.adminUnread ? " • رسالة غير مقروءة" : "") + (c.status === "closed" ? " • منتهية" : " • مفتوحة");
      button.appendChild(title); button.appendChild(preview); button.appendChild(meta);
      button.onclick = function () { openAdminConversation(c.uid, c); };
      list.appendChild(button);
    });
  }

  function openAdminConversation(uid, meta) {
    if (!adminOk || !db) return;
    activeAdminChatUid = uid;
    var area = document.getElementById("adminChatArea");
    var title = document.getElementById("adminChatTitle");
    if (area) area.classList.remove("hidden");
    if (title) title.textContent = (meta.customerName || "زبون") + " — " + (meta.customerPhone || "");
    drawAdminConversations();
    var ref = db.collection(CHAT_PATH).doc(uid);
    ref.update({ adminUnread: false }).catch(function (err) { console.warn(err); });
    if (adminConversationStatusUnsub) adminConversationStatusUnsub();
    adminConversationStatusUnsub = ref.onSnapshot(function (doc) {
      if (activeAdminChatUid !== uid) return;
      updateAdminChatControls(doc.exists ? doc.data() : null);
    }, function (err) { console.error("Admin conversation status:", err); });
    if (adminThreadUnsub) adminThreadUnsub();
    adminThreadUnsub = ref.collection("messages").orderBy("createdAt", "asc").onSnapshot(function (snap) {
      adminChatMessages = [];
      snap.forEach(function (doc) { adminChatMessages.push(Object.assign({ id: doc.id }, doc.data())); });
      renderChatMessages("adminChatThread", adminChatMessages, true);
    }, function (err) { console.error("Admin chat thread:", err); });
  }

  function updateAdminChatControls(data) {
    var closed = !data || data.status === "closed";
    var status = document.getElementById("adminChatStatus");
    var input = document.getElementById("adminReplyText");
    var send = document.getElementById("adminSendReply");
    var end = document.getElementById("adminEndChat");
    var del = document.getElementById("adminDeleteChat");
    if (status) status.textContent = !data ? "المحادثة غير موجودة" : (closed ? "انتهت المحادثة — يمكنك حذف رسائلها" : "المحادثة مفتوحة");
    if (input) { input.disabled = closed; input.placeholder = closed ? "المحادثة منتهية؛ احذفها لبدء محادثة جديدة" : "اكتب ردك للزبون..."; }
    if (send) send.disabled = closed;
    if (end) end.disabled = closed;
    if (del) del.disabled = !data;
  }

  async function endAdminConversation() {
    if (!adminOk || !activeAdminChatUid || !auth.currentUser) return;
    if (!confirm("هل تريد إنهاء هذه المحادثة؟ بعد الإنهاء لن يستطيع الزبون إرسال رسائل جديدة حتى تحذف المحادثة.")) return;
    try {
      await db.collection(CHAT_PATH).doc(activeAdminChatUid).update({ status: "closed", closedAt: Date.now() });
      updateAdminChatControls({ status: "closed" });
    } catch (err) {
      console.error("End conversation failed:", err);
      alert("تعذر إنهاء المحادثة. تحقق من قواعد Firestore.");
    }
  }

  async function deleteAdminConversationMessages() {
    if (!adminOk || !activeAdminChatUid || !auth.currentUser) return;
    var uid = activeAdminChatUid;
    var convRef = db.collection(CHAT_PATH).doc(uid);
    try {
      var parent = await convRef.get();
      if (!parent.exists) return alert("المحادثة غير موجودة أو حُذفت مسبقاً.");
      if (parent.data().status !== "closed") {
        if (!confirm("يجب إنهاء المحادثة أولاً. هل تريد إنهاءها ثم حذف جميع رسائلها نهائياً؟")) return;
        await convRef.update({ status: "closed", closedAt: Date.now() });
      } else if (!confirm("تأكيد حذف جميع رسائل هذه المحادثة نهائياً؟ لا يمكن التراجع عن الحذف.")) return;
      var messagesRef = convRef.collection("messages");
      while (true) {
        var page = await messagesRef.limit(400).get();
        if (page.empty) break;
        var batch = db.batch();
        page.docs.forEach(function (doc) { batch.delete(doc.ref); });
        await batch.commit();
      }
      await convRef.delete();
      if (adminThreadUnsub) { adminThreadUnsub(); adminThreadUnsub = null; }
      if (adminConversationStatusUnsub) { adminConversationStatusUnsub(); adminConversationStatusUnsub = null; }
      activeAdminChatUid = "";
      adminChatMessages = [];
      var area = document.getElementById("adminChatArea");
      if (area) area.classList.add("hidden");
      alert("تم حذف رسائل المحادثة وبياناتها بنجاح. حساب الزبون بقي محفوظاً.");
    } catch (err) {
      console.error("Delete conversation failed:", err);
      alert("تعذر حذف المحادثة بالكامل. راجع الاتصال وقواعد Firestore ثم أعد المحاولة.");
    }
  }

  async function sendAdminChatReply() {
    if (!adminOk || !activeAdminChatUid || !auth.currentUser) return;
    var uid = activeAdminChatUid;
    var adminUid = auth.currentUser.uid;
    var input = document.getElementById("adminReplyText");
    var value = input && input.value.trim();
    if (!value) return alert("اكتب الرد أولاً.");
    if (value.length > 4000) return alert("الرد طويل جداً. اختصر الرسالة إلى 4000 حرف.");
    try {
      var convRef = db.collection(CHAT_PATH).doc(uid);
      var conversation = await convRef.get();
      if (!conversation.exists || conversation.data().status === "closed") {
        return alert("هذه المحادثة منتهية ولا يمكن الرد عليها.");
      }
      // لا تسمح بتغيير المحادثة المستهدفة أثناء انتظار قراءة حالتها.
      if (activeAdminChatUid !== uid || !adminOk || !auth.currentUser || auth.currentUser.uid !== adminUid) return;
      var now = Date.now();
      var msgRef = convRef.collection("messages").doc();
      var batch = db.batch();
      batch.set(msgRef, {
        senderUid: adminUid, senderRole: "admin",
        text: value, image: "", createdAt: now,
        date: new Date(now).toLocaleString("ar-IQ")
      });
      batch.set(convRef, {
        lastMessage: value.slice(0, 180), lastMessageAt: now,
        lastSenderRole: "admin", adminUnread: false, customerUnread: true
      }, { merge: true });
      await batch.commit();
      if (activeAdminChatUid === uid && input) input.value = "";
    } catch (err) {
      console.error("Admin reply failed:", err);
      alert("تعذر إرسال الرد. تحقق من الاتصال وصلاحيات Firestore.");
    }
  }

  async function editCustomerChatMessage(uid, message) {
    if (!adminOk || !uid || !message || message.senderRole !== "customer") return;
    var updated = window.prompt("تعديل رسالة الزبون:", message.text || "");
    if (updated === null) return;
    try {
      await db.collection(CHAT_PATH).doc(uid).collection("messages").doc(message.id).update({
        text: updated.trim(),
        editedAt: Date.now(),
        editedBy: auth.currentUser.uid
      });
    } catch (err) {
      console.error("Edit customer message failed:", err);
      alert("تعذر تعديل الرسالة. تحقق من قواعد Firestore.");
    }
  }

  async function editLegacyMessage(id) {
    if (!adminOk) return;
    var msg = msgs.find(function (m) { return String(m.id) === String(id); });
    if (!msg) return;
    var updated = window.prompt("تعديل الرسالة الواردة:", msg.text || "");
    if (updated === null) return;
    try {
      await db.collection(STORE_DOC_PATH + "/messages").doc(id).update({ text: updated.trim() });
      if (msg.migratedToConversation && msg.customerUid) {
        await db.collection(CHAT_PATH).doc(msg.customerUid)
          .collection("messages").doc("legacy_" + id)
          .update({ text: updated.trim(), editedAt: Date.now(), editedBy: auth.currentUser.uid });
      }
    } catch (err) {
      console.error(err);
      alert("تعذر تعديل الرسالة القديمة أو نسختها داخل المحادثة.");
    }
  }

  async function linkLegacyMessageToAccount(id) {
    if (!adminOk || !auth.currentUser) return;
    var msg = msgs.find(function (m) { return String(m.id) === String(id); });
    if (!msg) return;
    if (msg.migratedToConversation) return alert("هذه الرسالة مرتبطة بحساب بالفعل.");
    var phone = normalizeCustomerPhone(msg.phone || "");
    if (!/^9647\d{9}$/.test(phone)) return alert("رقم الهاتف في الرسالة القديمة غير صالح أو غير مكتمل.");
    try {
      var matches = await db.collection(CUSTOMER_PATH).where("phone", "==", phone).get();
      if (matches.empty) return alert("لم نعثر على حساب مسجل بهذا الرقم. اطلب من الزبون إنشاء حساب أولاً.");
      if (matches.size !== 1) return alert("وجدنا أكثر من حساب بهذا الرقم. لا يمكن الربط تلقائياً؛ راجع الحسابات يدوياً.");
      var customerDoc = matches.docs[0];
      var profile = customerDoc.data();
      var nameMatches = String(profile.name || "").trim().toLowerCase() === String(msg.name || "").trim().toLowerCase();
      if (!nameMatches && !confirm("اسم الحساب يختلف عن اسم الرسالة القديمة. هل تحققت بنفسك من هوية الزبون ورقم هاتفه وتريد ربط الرسالة بهذا الحساب؟")) return;
      if (!confirm("سيتم إظهار هذه الرسالة القديمة داخل محادثة حساب " + (profile.name || "") + " (" + phone + "). هل تؤكد الربط؟")) return;
      var uid = customerDoc.id;
      var convRef = db.collection(CHAT_PATH).doc(uid);
      var convSnap = await convRef.get();
      var legacyRef = db.collection(STORE_DOC_PATH + "/messages").doc(id);
      var messageRef = convRef.collection("messages").doc("legacy_" + id);
      var now = Date.now();
      var createdAt = Number(msg.createdAt) || now;
      var batch = db.batch();
      if (!convSnap.exists) {
        batch.set(convRef, {
          customerUid: uid, customerName: profile.name || msg.name || "",
          customerPhone: profile.phone || phone, customerAddr: profile.addr || msg.addr || "",
          status: "open",
          lastMessage: (msg.text || "صورة مرفقة").slice(0, 180),
          lastMessageAt: createdAt, lastSenderRole: "customer",
          adminUnread: true, customerUnread: false
        });
      } else if (createdAt >= Number(convSnap.data().lastMessageAt || 0)) {
        batch.update(convRef, {
          lastMessage: (msg.text || "صورة مرفقة").slice(0, 180),
          lastMessageAt: createdAt, lastSenderRole: "customer",
          adminUnread: true, customerUnread: false
        });
      }
      batch.set(messageRef, {
        senderUid: uid, senderRole: "customer",
        name: msg.name || profile.name || "",
        phone: profile.phone || phone, addr: msg.addr || profile.addr || "",
        text: msg.text || "", image: msg.image || "",
        createdAt: createdAt, date: msg.date || new Date(createdAt).toLocaleString("ar-IQ"),
        migratedFrom: String(id)
      });
      batch.update(legacyRef, {
        customerUid: uid, migratedToConversation: true,
        linkedAt: now, linkedBy: auth.currentUser.uid
      });
      await batch.commit();
      await convRef.update({ adminUnread: false }).catch(function () {});
      alert("تم ربط الرسالة القديمة بحساب الزبون بنجاح، وبقيت النسخة الأصلية محفوظة في الرسائل القديمة.");
    } catch (err) {
      console.error("Legacy message migration failed:", err);
      alert("تعذر ربط الرسالة. تحقق من قواعد Firestore الجديدة.");
    }
  }

  function renderLegacyEditButtons() {
    var list = document.getElementById("adminMsgList");
    if (!list || !adminOk) return;
    Array.prototype.forEach.call(list.children, function (row, index) {
      var msg = msgs[index];
      if (!msg || row.querySelector(".legacy-msg-edit")) return;
      var button = document.createElement("button");
      button.type = "button";
      button.className = "btn-light legacy-msg-edit";
      button.textContent = "تعديل";
      button.style.marginTop = "6px";
      button.onclick = function () { editLegacyMessage(msg.id); };
      row.appendChild(button);
      if (!msg.migratedToConversation) {
        var linkButton = document.createElement("button");
        linkButton.type = "button";
        linkButton.className = "btn-light legacy-msg-link";
        linkButton.textContent = "ربط بحساب الزبون";
        linkButton.style.marginTop = "6px";
        linkButton.style.marginRight = "6px";
        linkButton.onclick = function () { linkLegacyMessageToAccount(msg.id); };
        row.appendChild(linkButton);
      } else {
        var linked = document.createElement("small");
        linked.textContent = "✓ مرتبطة بمحادثة الحساب";
        linked.style.cssText = "display:block;color:#637050;margin-top:6px;font-weight:700";
        row.appendChild(linked);
      }
    });
  }

  var legacyDrawAdminMsgs = drawAdminMsgs;
  drawAdminMsgs = function () {
    legacyDrawAdminMsgs();
    renderLegacyEditButtons();
    drawAdminConversations();
  };

  var legacyShowAdminTab = showAdminTab;
  showAdminTab = function (tabId) {
    legacyShowAdminTab(tabId);
    if (tabId === "tabMsg") {
      drawAdminConversations();
      renderLegacyEditButtons();
    }
  };

  var legacyOpenBox = openBox;
  var customerAuthReady = false;
  var customerAuthReadyWaiters = [];
  function waitForCustomerAuthReady() {
    if (customerAuthReady) return Promise.resolve();
    return new Promise(function (resolve) { customerAuthReadyWaiters.push(resolve); });
  }
  openBox = async function (id) {
    if (id === "talkSection") {
      // انتظر استعادة Firebase لجلسة الدخول بعد تحديث الصفحة.
      await waitForCustomerAuthReady();
      var user = auth && auth.currentUser;
      // قد تكتمل استعادة الجلسة قبل تحميل ملف الزبون؛ حمّله عند فتح المحادثة.
      if (user && (!customer || customer.uid !== user.uid)) {
        try {
          var profileSnap = await db.doc(CUSTOMER_PATH + "/" + user.uid).get();
          if (profileSnap.exists) {
            updateCustomerUi(Object.assign({}, profileSnap.data(), { uid: user.uid }));
          }
        } catch (err) {
          console.error("Customer profile restore before chat:", err);
          showCustomerError("تعذر استعادة حسابك حالياً. تحقق من اتصال الإنترنت وحاول مجدداً.");
          return;
        }
      }
      if (!customer || !customer.uid || !user || customer.uid !== user.uid) {
        alert("سجّل الدخول إلى حسابك أولاً حتى تكون محادثتك محفوظة.");
        var gate = document.getElementById("customerGate");
        var main = document.getElementById("storeMain");
        if (gate) gate.classList.remove("hidden");
        if (main) main.classList.add("hidden");
        return;
      }
    }
    legacyOpenBox(id);
    if (id === "talkSection") listenCustomerChat();
  };

  var legacyOpenBottomSheet = openBottomSheet;
  openBottomSheet = function (kind, button) {
    legacyOpenBottomSheet(kind, button);
    if (kind === "account") {
      var content = document.getElementById("bottomSheetContent");
      if (content) {
        Array.prototype.forEach.call(content.querySelectorAll("button"), function (b) {
          if (b.textContent.trim() === "التواصل مع المتجر") b.textContent = "محادثاتي";
        });
      }
    }
  };

  syncEntryVisibility = function () {
    var gate = document.getElementById("customerGate");
    var main = document.getElementById("storeMain");
    var bar = document.getElementById("customerBar");
    var signedCustomer = !!(customer && customer.uid && auth && auth.currentUser && auth.currentUser.uid === customer.uid);
    if (signedCustomer) {
      if (gate) gate.classList.add("hidden");
      if (main) main.classList.remove("hidden");
      if (bar) bar.classList.add("hidden");
      var pairs = [["activeCustName", customer.name], ["activeCustPhone", customer.phone], ["activeCustAddr", customer.addr]];
      pairs.forEach(function (p) { var el = document.getElementById(p[0]); if (el) el.textContent = p[1] || ""; });
    } else if (adminOk) {
      if (gate) gate.classList.add("hidden");
      if (main) main.classList.remove("hidden");
      if (bar) bar.classList.add("hidden");
    } else {
      if (gate) gate.classList.remove("hidden");
      if (main) main.classList.add("hidden");
      if (bar) bar.classList.add("hidden");
    }
    document.body.classList.toggle("is-entry", !signedCustomer && !adminOk);
  };

  registerCustomer = async function () {
    var name = document.getElementById("custNameInput").value.trim();
    var rawPhone = document.getElementById("custPhoneInput").value.trim();
    var phone = normalizeCustomerPhone(rawPhone);
    var addr = document.getElementById("custAddrInput").value.trim();
    if (!name || !phone || !addr) return showCustomerError("يرجى إدخال الاسم ورقم الهاتف والعنوان.");
    if (!/^9647\d{9}$/.test(phone)) return showCustomerError("اكتب رقم هاتف عراقي صحيحاً، مثال: 07xxxxxxxxx.");
    try {
      clearCustomerError();
      var current = auth.currentUser;
      if (current && !current.isAnonymous) {
        await auth.signOut();
        current = null;
      }
      if (!current) current = (await auth.signInAnonymously()).user;
      var profile = {
        uid: current.uid, name: name, phone: phone, addr: addr,
        createdAt: customer && customer.uid === current.uid && customer.createdAt ? customer.createdAt : Date.now(),
        updatedAt: Date.now()
      };
      await db.doc(CUSTOMER_PATH + "/" + current.uid).set(profile, { merge: true });
      updateCustomerUi(profile);
      customerEditing = false;
    } catch (err) {
      console.error("Customer registration error:", err);
      showCustomerError("تعذر حفظ بياناتك. تأكد من تفعيل تسجيل الدخول المجهول في Firebase ومن اتصال الإنترنت.");
    }
  };

  async function loginCustomer() {
    return registerCustomer();
  }

  switchCustomer = function () {
    customerEditing = !!(customer && customer.uid);
    document.getElementById("custNameInput").value = customer ? customer.name || "" : "";
    document.getElementById("custPhoneInput").value = customer ? customer.phone || "" : "";
    document.getElementById("custAddrInput").value = customer ? customer.addr || "" : "";
    var gate = document.getElementById("customerGate");
    var main = document.getElementById("storeMain");
    if (gate) gate.classList.remove("hidden");
    if (main) main.classList.add("hidden");
    var submit = document.querySelector("#customerGate .entry-submit");
    if (submit) submit.innerHTML = (customerEditing ? "حفظ بياناتي" : "الدخول إلى المتجر") + " <span>←</span>";
  };

  customerLogout = function () {
    if (!confirm("هل تريد تسجيل الخروج من حسابك؟")) return;
    stopCustomerChatListener();
    customer = null;
    writeData("customer", null);
    customerChatMessages = [];
    ["custNameInput", "custPhoneInput", "custAddrInput"].forEach(function (id) {
      var el = document.getElementById(id); if (el) el.value = "";
    });
    closeBottomSheet();
    if (auth && auth.currentUser) {
      auth.signOut().catch(function (err) { console.error("Customer logout:", err); });
    }
    syncEntryVisibility();
  };

  sendMsg = async function (viaWA) {
    if (!customer || !customer.uid || !auth.currentUser || auth.currentUser.uid !== customer.uid || !db) {
      return alert("أدخل اسمك ورقم هاتفك وعنوانك أولاً.");
    }
    var name = customer.name || "";
    var phone = customer.phone || "";
    var addr = customer.addr || "";
    var text = document.getElementById("msgText").value.trim();
    if (!text) return alert("اكتب رسالتك قبل الإرسال.");
    var now = Date.now();
    var convRef = db.collection(CHAT_PATH).doc(customer.uid);
    var msgRef = convRef.collection("messages").doc();
    var batch = db.batch();
    batch.set(msgRef, {
      senderUid: customer.uid, senderRole: "customer",
      name: name, phone: phone, addr: addr,
      text: text, createdAt: now,
      date: new Date(now).toLocaleString("ar-IQ")
    });
    batch.set(convRef, {
      customerUid: customer.uid, customerName: name,
      customerPhone: phone, customerAddr: addr,
      lastMessage: text.slice(0, 180),
      lastMessageAt: now, lastSenderRole: "customer",
      adminUnread: true, customerUnread: false, status: "open"
    }, { merge: true });
    try {
      await batch.commit();
      document.getElementById("msgText").value = "";
      document.getElementById("talkDone").classList.remove("hidden");
      listenCustomerChat();
    } catch (err) {
      console.error("Customer chat send error:", err);
      alert("تعذر إرسال الرسالة. تحقق من قواعد Firestore.");
      return;
    }
    if (viaWA) {
      var waMsg = "*رسالة من زبون متجر " + (siteConfig.brandName || "Dr Samah Store") + "*\nالاسم: " + name + "\nالهاتف: " + phone + "\nالرسالة: " + text;
      window.open("https://wa.me/" + WA + "?text=" + encodeURIComponent(waMsg), "_blank");
    }
  };

  var oldAuthListenerInstalled = false;
  if (auth && !oldAuthListenerInstalled) {
    oldAuthListenerInstalled = true;
    auth.onAuthStateChanged(function (user) {
      if (!customerAuthReady) {
        customerAuthReady = true;
        customerAuthReadyWaiters.splice(0).forEach(function (resolve) { resolve(); });
      }
      if (!user) {
        startConversationListeners();
        return;
      }
      if (user.email && user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) {
        if (adminChatsUnsub === null) startConversationListeners();
      } else {
        loadCustomerProfile(user);
        startConversationListeners();
      }
    });
  }

  // لا تبدأ جلسة مجهولة هنا: قد تكون Firebase ما زالت تستعيد جلسة المدير المحفوظة.
  // initFirebase في index.html يتولى إنشاء جلسة الزبون المجهولة بعد اكتمال استعادة المصادقة.
  setupChatUi();
  if (customer && customer.uid && auth.currentUser && auth.currentUser.uid === customer.uid) listenCustomerChat();
  if (adminOk) startConversationListeners();
})();