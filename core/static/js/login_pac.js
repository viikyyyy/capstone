/* =========================================================
   login_pac.js · Portal de ingreso para pacientes
   Los valores que entrega Django (token CSRF y URLs) se leen
   desde los atributos data-* del <body> en login_pac.html.
   ========================================================= */
"use strict";
const $ = s => document.querySelector(s),
  enc = new TextEncoder();
const CFG = document.body.dataset;
const CSRF = CFG.csrf,
  URL_REG = CFG.urlRegistro,
  URL_LOGIN = CFG.urlLogin,
  URL_CONF = CFG.urlConfirmar,
  URL_RESEND = CFG.urlReenviar,
  URL_RECOVER = CFG.urlRecuperar,
  URL_RESET = CFG.urlRecuperarConfirmar;

/* Toda la autenticación ocurre en el servidor (Django): aquí solo se envían los datos. */
async function post(url, body) {
  const r = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-CSRFToken": CSRF
    },
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ("Error " + r.status));
  return j;
}

let pend = "",
  fgMail = ""; // correo que confirma su cuenta / que recupera su contraseña
function cool(b, s = 60) {
  b.disabled = true;
  let n = s;
  const t = setInterval(() => {
    b.textContent = n > 0 ? `Reenviar código (${n})` : "Reenviar código";
    if (n-- <= 0) {
      clearInterval(t);
      b.disabled = false
    }
  }, 1000)
}
const soloNum = id => $(id).value.replace(/\D/g, "");

/* ---------- validaciones ---------- */
const emailOk = e => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120;

function rutOk(r) {
  const c = r.replace(/[.\-\s]/g, "").toUpperCase();
  if (!/^\d{7,8}[\dK]$/.test(c)) return false;
  let s = 0,
    m = 2;
  for (let i = c.length - 2; i >= 0; i--) {
    s += +c[i] * m;
    m = m === 7 ? 2 : m + 1
  }
  const dv = 11 - (s % 11);
  return c.at(-1) === (dv === 11 ? "0" : dv === 10 ? "K" : String(dv));
}
const rutNorm = r => {
  const c = r.replace(/[.\-\s]/g, "").toUpperCase();
  return c.slice(0, -1) + "-" + c.slice(-1)
};
const norm = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const rutFmt = v => {
  const c = v.replace(/[^0-9kK]/g, "").toUpperCase().slice(0, 9);
  return c.length < 2 ? c : c.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "-" + c.slice(-1)
};
/* Reglas de contraseña (NIST SP 800-63B / OWASP ASVS): largo 8–64, sin reglas de composición,
   y rechazo de claves comunes, filtradas, secuencias y datos personales. El servidor debe repetir estas mismas validaciones. */
const COMMON = new Set(["123456", "12345678", "123456789", "1234567890", "password", "contrasena", "qwerty", "qwertyuiop", "abc123", "111111", "000000", "iloveyou", "admin", "welcome", "letmein", "monkey", "dragon", "football", "sunshine", "princess", "master", "login", "passw0rd", "123123", "654321", "1q2w3e4r", "1qaz2wsx", "asdfghjkl", "zxcvbnm", "chile", "santiago", "colocolo", "universidad", "futbol", "teamo", "tequiero", "hola", "clave", "bienvenido", "medico", "paciente", "salud", "hospital", "aquilesmiro"]);
const isCommon = p => {
  const s = norm(p).replace(/\s/g, "");
  return COMMON.has(s) || COMMON.has(s.replace(/[^a-z]+$/, ""))
};
const RUNS = ["0123456789", "9876543210", "abcdefghijklmnopqrstuvwxyz", "zyxwvutsrqponmlkjihgfedcba", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
const hasSeq = p => {
  const s = norm(p);
  return /(.)\1{3,}/.test(s) || /^(.{1,4})\1{2,}$/.test(s) || RUNS.some(r => {
    for (let i = 0; i + 5 <= r.length; i++)
      if (s.includes(r.slice(i, i + 5))) return true;
    return false
  })
};

function ctxBad(p, x) {
  const s = norm(p).replace(/[^a-z0-9]/g, ""),
    t = ["aquilesmiro", "aquiles", "hospital", "lifeguard"],
    u = x.e.split("@")[0],
    r = x.r.replace(/[^0-9kK]/g, "");
  x.n.split(" ").forEach(w => {
    if (w.length >= 4) t.push(w)
  });
  if (u.length >= 4) t.push(u);
  if (r.length >= 6) t.push(r.slice(0, -1), r);
  return t.some(w => {
    const k = norm(w).replace(/[^a-z0-9]/g, "");
    return k && s.includes(k)
  })
}
/* Consulta de filtraciones con k-anonymity: solo se envían los 5 primeros caracteres del hash SHA-1 (la clave nunca sale del navegador) */
async function leaked(p) {
  const b = await crypto.subtle.digest("SHA-1", enc.encode(p.normalize("NFKC"))),
    h = [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
  const r = await fetch("https://api.pwnedpasswords.com/range/" + h.slice(0, 5), {
    referrerPolicy: "no-referrer",
    credentials: "omit"
  });
  if (!r.ok) throw 0;
  return (await r.text()).split("\n").some(l => {
    const [x, c] = l.trim().split(":");
    return x === h.slice(5) && +c > 0
  })
}

/* ---------- interfaz ---------- */
const views = ["login", "register", "forgot", "confirm", "code"];

function go(v) {
  views.forEach(n => $("#v-" + n).hidden = n !== v);
  say("");
  document.querySelectorAll("form").forEach(f => f.reset());
  $("#fg1").hidden = false;
  $("#fg2").hidden = true;
  step(1);
  upd();
  document.querySelectorAll(".fe").forEach(e => e.textContent = "");
  const f = $("#v-" + v).querySelector("input");
  if (f) f.focus()
}

function say(t, type = "") {
  const m = $("#msg");
  m.textContent = t;
  m.className = "msg " + type
}
document.addEventListener("click", e => {
  const g = e.target.closest("[data-go]");
  if (g) go(g.dataset.go);
  const p = e.target.closest("[data-eye]");
  if (p) {
    const i = $("#" + p.dataset.eye),
      h = i.type === "password";
    i.type = h ? "text" : "password";
    p.textContent = h ? "Ocultar" : "Mostrar"
  }
});
const reg = () => ({
  n: $("#r-name").value.trim().replace(/\s+/g, " "),
  r: $("#r-rut").value.trim(),
  f: $("#r-fn").value,
  e: $("#r-email").value.trim().toLowerCase()
});
let lk = {
    p: null,
    r: null
  },
  tm;
const rules = p => {
  if (!p) return {
    len: "",
    bad: "",
    seq: "",
    ctx: ""
  };
  const L = [...p].length,
    x = reg();
  return {
    len: L >= 8 && L <= 64 ? "ok" : "no",
    bad: isCommon(p) ? "no" : lk.p !== p || lk.r === null ? "wait" : lk.r === true ? "no" : "ok",
    seq: hasSeq(p) ? "no" : "ok",
    ctx: ctxBad(p, x) ? "no" : "ok"
  }
};

function upd() {
  const p = $("#r-pass").value,
    R = rules(p),
    L = [...p].length,
    v = Object.values(R),
    m = $("#meter");
  document.querySelectorAll("#rules li").forEach(li => li.className = R[li.dataset.r]);
  let w = 0,
    c = "#b3261e",
    t = "";
  if (p) {
    if (v.includes("no")) {
      w = 25;
      t = "Débil: revisa los requisitos marcados."
    } else if (v.includes("wait")) {
      w = 40;
      c = "#8aa";
      t = "Verificando…"
    } else if (L < 12) {
      w = 55;
      c = "#d98a00";
      t = "Aceptable. Más larga sería mejor."
    } else if (L < 15) {
      w = 78;
      c = "#1b7a4b";
      t = "Buena"
    } else {
      w = 100;
      c = "#1b7a4b";
      t = "Excelente: una frase larga es lo más seguro."
    }
  }
  m.style.width = w + "%";
  m.style.background = c;
  $("#pw-lvl").textContent = t
}
async function checkLeak(p) {
  lk = {
    p,
    r: null
  };
  let r;
  try {
    r = await leaked(p)
  } catch {
    r = "err"
  }
  if (lk.p === p) {
    lk.r = r;
    upd()
  }
}
const fe = (id, t) => {
  $("#" + id).textContent = t
};

function step(n) {
  $("#s1").hidden = n !== 1;
  $("#s2").hidden = n !== 2;
  $("#r-step").textContent = n === 1 ? "Paso 1 de 2 · Tus datos" : "Paso 2 de 2 · Tu contraseña";
  document.querySelectorAll(".steps i").forEach((d, i) => d.classList.toggle("on", i < n))
}
const dobOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= "1900-01-01" && v <= new Date().toISOString().slice(0, 10);

function step1() {
  const x = reg(),
    c = [
      ["e-name", x.n.length >= 5 && x.n.includes(" ") && /^[\p{L}\s'.-]+$/u.test(x.n), "Escribe tu nombre y al menos un apellido (solo letras)."],
      ["e-rut", rutOk(x.r), "Revisa tu RUT. Ejemplo: 12.345.678-5"],
      ["e-fn", dobOk(x.f), "Ingresa tu fecha de nacimiento."],
      ["e-email", emailOk(x.e), "Escribe un correo válido. Ejemplo: nombre@correo.cl"]
    ];
  c.forEach(([i, ok, m]) => fe(i, ok ? "" : m));
  return c.every(k => k[1])
}
$("#r-rut").addEventListener("input", e => {
  e.target.value = rutFmt(e.target.value)
});
["name", "rut", "fn", "email"].forEach(k => $("#r-" + k).addEventListener("input", () => {
  fe("e-" + k, "");
  upd()
}));
$("#r-next").onclick = () => {
  if (step1()) {
    step(2);
    $("#r-pass").focus()
  }
};
$("#r-back").onclick = () => {
  step(1);
  $("#r-rut").focus()
};
$("#r-pass").addEventListener("input", () => {
  upd();
  clearTimeout(tm);
  const p = $("#r-pass").value,
    L = [...p].length;
  if (L >= 8 && L <= 64 && !isCommon(p) && lk.p !== p) tm = setTimeout(() => {
    if ($("#r-pass").value === p) checkLeak(p)
  }, 450)
});
$("#r-pass2").addEventListener("input", () => fe("e-pass2", $("#r-pass2").value && $("#r-pass2").value !== $("#r-pass").value ? "Las contraseñas no coinciden." : ""));


/* ---------- registro: el servidor verifica RUT + fecha de nacimiento y vincula la cuenta con su ficha ---------- */
$("#f-reg").addEventListener("submit", async ev => {
  ev.preventDefault();
  if (!$("#s1").hidden) {
    if (step1()) {
      step(2);
      $("#r-pass").focus()
    }
    return
  }
  const btn = ev.submitter,
    x = reg(),
    p = $("#r-pass").value;
  btn.disabled = true;
  try {
    if (p && [...p].length >= 8 && (lk.p !== p || lk.r === null)) await checkLeak(p);
    upd();
    if (Object.values(rules(p)).some(v => v !== "ok")) return say("Revisa los requisitos de tu contraseña.", "err");
    if (p !== $("#r-pass2").value) return fe("e-pass2", "Las contraseñas no coinciden.");
    await post(URL_REG, {
      n: x.n,
      r: x.r,
      fn: x.f,
      e: x.e,
      pw: p
    });
    pend = x.e;
    go("confirm");
    $("#cf-mail").textContent = pend;
    cool($("#cf-re"));
    say("Te enviamos un código a tu correo.", "ok");
  } catch (e) {
    say(e.message, "err")
  } finally {
    btn.disabled = false
  }
});

/* ---------- inicio de sesión: si es correcto, el servidor indica el destino (lobby_paciente) ---------- */
$("#f-login").addEventListener("submit", async ev => {
  ev.preventDefault();
  const btn = ev.submitter,
    ident = $("#l-email").value.trim(),
    p = $("#l-pass").value;
  if (!ident || !p) return say("Ingresa tu correo o RUT y tu contraseña.", "err");
  btn.disabled = true;
  try {
    const j = await post(URL_LOGIN, {
      username: ident,
      password: p
    });
    location.href = j.destino
  } catch (e) {
    say(e.message, "err");
    btn.disabled = false
  }
});

/* ---------- confirmación de correo (registro) ---------- */
$("#f-conf").addEventListener("submit", async ev => {
  ev.preventDefault();
  const btn = ev.submitter,
    c = soloNum("#cf-code");
  if (c.length !== 6) return say("Escribe el código de 6 dígitos.", "err");
  btn.disabled = true;
  try {
    await post(URL_CONF, {
      e: pend,
      c
    });
    go("code")
  } catch (e) {
    say(e.message, "err")
  } finally {
    btn.disabled = false
  }
});
$("#cf-re").onclick = async () => {
  try {
    await post(URL_RESEND, {
      e: pend
    });
    say("Si el correo corresponde a una cuenta pendiente, te enviamos un nuevo código.", "ok");
    cool($("#cf-re"))
  } catch (e) {
    say(e.message, "err")
  }
};

/* ---------- recuperación: 1) correo → 2) código + nueva contraseña ---------- */
$("#f-forgot").addEventListener("submit", async ev => {
  ev.preventDefault();
  const btn = ev.submitter;
  if (!$("#fg2").hidden) {
    const c = soloNum("#fg-code"),
      p = $("#fg-pass").value,
      L = [...p].length;
    if (c.length !== 6) return say("Escribe el código de 6 dígitos.", "err");
    if (L < 8 || L > 64) return say("La contraseña debe tener entre 8 y 64 caracteres.", "err");
    if (p !== $("#fg-pass2").value) return say("Las contraseñas no coinciden.", "err");
    if (isCommon(p) || hasSeq(p)) return say("Elige una contraseña menos predecible (sin claves comunes ni secuencias).", "err");
    btn.disabled = true;
    try {
      try {
        if (await leaked(p)) return say("Esa contraseña aparece en filtraciones conocidas. Elige otra.", "err")
      } catch {}
      await post(URL_RESET, {
        e: fgMail,
        c,
        pw: p
      });
      go("login");
      say("Contraseña actualizada. Ya puedes iniciar sesión.", "ok");
    } catch (e) {
      say(e.message, "err")
    } finally {
      btn.disabled = false
    }
    return;
  }
  const email = $("#f-email").value.trim().toLowerCase();
  if (!emailOk(email)) return say("Escribe un correo electrónico válido.", "err");
  btn.disabled = true;
  try {
    await post(URL_RECOVER, {
      e: email
    });
    fgMail = email;
    $("#fg1").hidden = true;
    $("#fg2").hidden = false;
    $("#fg-code").focus();
    cool($("#fg-re"));
    say("Si el correo está registrado, te enviamos un código de 6 dígitos. Revisa también tu carpeta de spam.", "ok")
  } catch (e) {
    say(e.message, "err")
  } finally {
    btn.disabled = false
  }
});
$("#fg-re").onclick = async () => {
  try {
    await post(URL_RECOVER, {
      e: fgMail
    });
    say("Si el correo está registrado, te enviamos un nuevo código.", "ok");
    cool($("#fg-re"))
  } catch (e) {
    say(e.message, "err")
  }
};

if (new URLSearchParams(location.search).get("motivo") === "inactividad") say("Tu sesión se cerró por inactividad (8 minutos). Inicia sesión nuevamente.", "err");

/* ---------- botón Volver (antes era un onclick dentro del HTML) ---------- */
$(".opt-volver").addEventListener("click", e => {
  location.href = e.currentTarget.dataset.href
});
