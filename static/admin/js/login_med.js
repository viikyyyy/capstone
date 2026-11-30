/* =========================================================
   login_med.js · Portal de ingreso para personal médico
   Los valores que entrega Django (token CSRF y URLs) se leen
   desde los atributos data-* del <body> en login_med.html.
   ========================================================= */
"use strict";
const CFG = document.body.dataset;
// Los campos nacen en solo lectura para que el navegador no los rellene solo con datos guardados;
// se habilitan apenas la persona hace clic o escribe en ellos.
["username", "password"].forEach(id => {
  const el = document.getElementById(id),
    on = () => el.removeAttribute("readonly");
  ["focus", "pointerdown", "keydown"].forEach(ev => el.addEventListener(ev, on, {
    once: true
  }));
});
const pass = document.getElementById("password"),
  tg = document.getElementById("toggle-pass");
tg.addEventListener("click", () => {
  const hide = pass.type === "password";
  pass.type = hide ? "text" : "password";
  tg.textContent = hide ? "Ocultar" : "Mostrar";
});

// Si lo escrito parece un RUT (sin @), se formatea como XX.XXX.XXX-X mientras se escribe.
// Si es un correo, se deja tal cual.
const u = document.getElementById("username");
u.addEventListener("input", () => {
  const v = u.value;
  if (v.includes("@") || /[a-jl-zA-JL-Z]/.test(v) || !/^[\d.\-kK\s]*$/.test(v)) return;
  const c = v.replace(/[^0-9kK]/g, "").toUpperCase();
  if (c.length < 2) {
    u.value = c;
    return;
  }
  const body = c.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  u.value = body + "-" + c.slice(-1);
});

// ---------- Recuperar contraseña: 1) correo → 2) código + nueva contraseña ----------
(function() {
  const $ = i => document.getElementById(i),
    CSRF = CFG.csrf;
  let mail = "";
  const say = (t, k = "") => {
    $("rmsg").textContent = t;
    $("rmsg").className = "msg " + k
  };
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
    return j
  }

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

  function show(rec) {
    $("login-box").hidden = rec;
    $("rec").hidden = !rec;
    $("rc1").hidden = false;
    $("rc2").hidden = true;
    say("");
    if (rec) $("rc-mail").focus()
  }
  $("go-rec").addEventListener("click", e => {
    e.preventDefault();
    show(true)
  });
  $("rc-back").addEventListener("click", () => show(false));
  $("rc-eye").addEventListener("click", () => {
    const p = $("rc-pass"),
      h = p.type === "password";
    p.type = h ? "text" : "password";
    $("rc-eye").textContent = h ? "Ocultar" : "Mostrar"
  });
  $("f-rec").addEventListener("submit", async ev => {
    ev.preventDefault();
    const btn = ev.submitter;
    if (!$("rc2").hidden) {
      const c = $("rc-code").value.replace(/\D/g, ""),
        p = $("rc-pass").value,
        L = [...p].length;
      if (c.length !== 6) return say("Escribe el código de 6 dígitos.", "err");
      if (L < 8 || L > 64) return say("La contraseña debe tener entre 8 y 64 caracteres.", "err");
      if (p !== $("rc-pass2").value) return say("Las contraseñas no coinciden.", "err");
      btn.disabled = true;
      try {
        await post(CFG.urlRecuperarConfirmar, {
          e: mail,
          c,
          pw: p
        });
        show(false);
        const k = document.createElement("p");
        k.textContent = "Contraseña actualizada. Ya puedes iniciar sesión.";
        k.style.cssText = "color:#1b7a4b;text-align:center;font-size:.88rem";
        document.querySelector("#login-box .sub").after(k)
      } catch (e) {
        say(e.message, "err")
      } finally {
        btn.disabled = false
      }
      return
    }
    const em = $("rc-mail").value.trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(em)) return say("Escribe un correo electrónico válido.", "err");
    btn.disabled = true;
    try {
      await post(CFG.urlRecuperar, {
        e: em
      });
      mail = em;
      $("rc1").hidden = true;
      $("rc2").hidden = false;
      $("rc-code").focus();
      cool($("rc-re"));
      say("Si el correo está registrado, te enviamos un código de 6 dígitos. Revisa también tu carpeta de spam.", "ok")
    } catch (e) {
      say(e.message, "err")
    } finally {
      btn.disabled = false
    }
  });
  $("rc-re").addEventListener("click", async () => {
    try {
      await post(CFG.urlRecuperar, {
        e: mail
      });
      say("Si el correo está registrado, te enviamos un nuevo código.", "ok");
      cool($("rc-re"))
    } catch (e) {
      say(e.message, "err")
    }
  });
})();
