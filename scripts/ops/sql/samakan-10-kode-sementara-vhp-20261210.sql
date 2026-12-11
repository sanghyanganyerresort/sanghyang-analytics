-- Samakan "Stok 30 Nov" 10 barang berkode sementara (*W-) dengan VHP (saldo awal VHP = 0).
-- Permintaan pemilik 10 Des 2026; BELUM dijalankan. Jalankan di produksi hanya atas perintah pemilik.
-- Sumber: vhp_inventory_audit_alerts kategori opening_mismatch audit 10 Des 2026 (vhp_qty = 0 untuk kesepuluhnya).
-- Atomik: bila jumlah barang yang cocok bukan tepat 10, seluruh transaksi dibatalkan.
begin;

do $$
declare
  v_target constant text[][] := array[
    ['banquet','BQW-ICE-TONG'], ['banquet','BQW-PISAU-STAINLES'], ['banquet','BQW-SOUP-SOUN'],
    ['bar','BRW-DOUBLE-SHOOTER'], ['bar','BRW-GILBEYS-GIN'], ['bar','BRW-SPRITE-SLIM'],
    ['dbc','DCW-BAWANG-MERAH'], ['dbc','DCW-SYRUP-MONIN-GR'],
    ['hk','HKW-SEPATU-BOOTS-1'], ['sg_food','SFW-TUNA-CAN']];
  v_row record;
  v_count int := 0;
  v_store text;
begin
  for v_row in
    select i.* from public.sheet_hk_items i
    join unnest(v_target[:][1:1], v_target[:][2:2]) as t(store, item_code)
      on i.store = t.store and i.item_code = t.item_code
    where i.period_month = '2026-12-01'
    for update
  loop
    perform public._append_sheet_audit_log(
      v_row.property_id, 'stock', v_row.store, '2026-12-01', 'item_update', 'item', v_row.id::text,
      v_row.item_code, v_row.item_name,
      'Stok 30 Nov disamakan dengan saldo awal VHP (0)',
      'Permintaan pemilik 10 Des 2026: 10 barang kode sementara disamakan dengan VHP',
      jsonb_build_object('stock_awal', v_row.stock_awal, 'opening_locked', v_row.opening_locked),
      jsonb_build_object('stock_awal', 0, 'opening_locked', true),
      'system:owner-request');
    update public.sheet_hk_items
    set stock_awal = 0, opening_locked = true, version = version + 1, updated_at = now()
    where id = v_row.id;
    v_count := v_count + 1;
  end loop;

  if v_count <> 10 then
    raise exception 'Diharapkan 10 barang, ditemukan %; dibatalkan', v_count;
  end if;

  for v_row in
    select distinct i.property_id, i.store from public.sheet_hk_items i
    join unnest(v_target[:][1:1], v_target[:][2:2]) as t(store, item_code)
      on i.store = t.store and i.item_code = t.item_code
    where i.period_month = '2026-12-01'
  loop
    perform public.recalc_web_stock_month(v_row.property_id, v_row.store, '2026-12-01');
  end loop;
end $$;

-- Pemeriksaan: harus 10 baris dengan stock_awal 0.
select store, item_code, stock_awal, stock_akhir from public.sheet_hk_items
where period_month = '2026-12-01' and item_code ~ '^[A-Z]{2,4}W-' order by store, item_code;

commit;
