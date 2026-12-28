// Eyada UI behaviour: drag-to-reschedule, patient filter, prescription rows.
(function () {
  const toast = (msg, bad) => {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast' + (bad ? ' bad' : '');
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, 3200);
  };
  window.toast = toast;

  // ---- drag an appointment card onto a free slot ----
  const cards = document.querySelectorAll('.appt-card[draggable="true"]');
  cards.forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', card.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });

  document.querySelectorAll('.cell-free').forEach((cell) => {
    cell.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      cell.classList.add('drop-hover');
    });
    cell.addEventListener('dragleave', () => cell.classList.remove('drop-hover'));
    cell.addEventListener('drop', async (e) => {
      e.preventDefault();
      cell.classList.remove('drop-hover');
      const id = e.dataTransfer.getData('text/plain');
      if (!id) return;
      try {
        const res = await fetch('/appointments/' + id + '/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            doctor_id: cell.dataset.doctor,
            date: cell.dataset.date,
            start_time: cell.dataset.time
          })
        });
        const data = await res.json().catch(() => ({ ok: false }));
        if (data.ok) {
          location.reload();
        } else {
          cell.classList.add('drop-bad');
          setTimeout(() => cell.classList.remove('drop-bad'), 900);
          toast(data.message || 'تعذر تغيير الميعاد', true);
        }
      } catch (err) {
        toast('تعذر تغيير الميعاد', true);
      }
    });
  });

  // ---- filter the patient list on the booking form ----
  const filter = document.getElementById('patientFilter');
  const select = document.getElementById('patientSelect');
  if (filter && select) {
    const options = Array.from(select.options);
    filter.addEventListener('input', () => {
      const q = filter.value.trim().toLowerCase();
      select.innerHTML = '';
      options
        .filter((o) => !q || o.textContent.toLowerCase().includes(q))
        .forEach((o) => select.appendChild(o));
      if (select.options.length) select.selectedIndex = 0;
    });
  }

  // ---- prescription rows ----
  const table = document.getElementById('rxTable');
  const addBtn = document.getElementById('rxAdd');
  if (table && addBtn) {
    const body = table.querySelector('tbody');
    addBtn.addEventListener('click', () => {
      const first = body.querySelector('.rx-row');
      if (!first) return;
      const clone = first.cloneNode(true);
      clone.querySelectorAll('input').forEach((i) => { i.value = ''; });
      body.appendChild(clone);
      const input = clone.querySelector('input[name="drug_name"]');
      if (input) input.focus();
    });
    body.addEventListener('click', (e) => {
      if (!e.target.classList.contains('rx-del')) return;
      const rows = body.querySelectorAll('.rx-row');
      if (rows.length === 1) {
        rows[0].querySelectorAll('input').forEach((i) => { i.value = ''; });
        return;
      }
      e.target.closest('.rx-row').remove();
    });
  }
  // ---- invoice lines ----
  const lineTable = document.getElementById('lineTable');
  const lineAdd = document.getElementById('lineAdd');
  if (lineTable && lineAdd) {
    const body = lineTable.querySelector('tbody');
    const totalEl = document.getElementById('invTotal');
    const recalc = () => {
      if (!totalEl) return;
      let sum = 0;
      body.querySelectorAll('.line-row').forEach((row) => {
        const qtyEl = row.querySelector('input[name="qty"]');
        const priceEl = row.querySelector('input[name="unit_price"]');
        const qty = Number(qtyEl ? qtyEl.value : 0);
        const price = Number(priceEl ? priceEl.value : 0);
        if (Number.isFinite(qty) && Number.isFinite(price)) sum += qty * price;
      });
      const discEl0 = document.querySelector('#invForm input[name="discount"]');
      const disc = Number(discEl0 ? discEl0.value : 0);
      const net = Math.max(0, sum - (Number.isFinite(disc) ? disc : 0));
      totalEl.textContent = net.toLocaleString('en-US');
    };
    lineTable.addEventListener('input', recalc);
    lineTable.addEventListener('change', recalc);
    const discEl = document.querySelector('#invForm input[name="discount"]');
    if (discEl) discEl.addEventListener('input', recalc);
    recalc();

    lineAdd.addEventListener('click', () => {
      const first = body.querySelector('.line-row');
      if (!first) return;
      const clone = first.cloneNode(true);
      clone.querySelectorAll('input').forEach((i) => { if (i.name === 'qty') i.value = '1'; else i.value = ''; });
      body.appendChild(clone);
      const input = clone.querySelector('input[name="description"]');
      if (input) input.focus();
      recalc();
    });
    body.addEventListener('click', (e) => {
      if (!e.target.classList.contains('line-del')) return;
      const rows = body.querySelectorAll('.line-row');
      if (rows.length === 1) {
        rows[0].querySelectorAll('input').forEach((i) => { i.value = ''; });
        return;
      }
      e.target.closest('.line-row').remove();
      recalc();
    });
  }
})();
