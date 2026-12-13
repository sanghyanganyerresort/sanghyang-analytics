-- Migrasi 6 barang berkode sementara (*W-*) yang sudah memiliki padanan 1-ke-1 pasti di Master VHP Cloud
-- (audit 13 Des 2026). BELUM dijalankan di produksi; jalankan hanya atas perintah pemilik.
-- Catatan:
--   - 4 kode lain (BQW-ICE-TONG, BQW-PISAU-STAINLES, BQW-SOUP-SOUN [typo Soup Spoon], BRW-DOUBLE-SHOOTER)
--     memiliki lebih dari 1 kandidat di Master VHP sehingga butuh konfirmasi fisik sebelum dipetakan.
--   - 2 kode (MSW-GEAR-AKEBONNO, MSW-GEAR-AKEBONNO-2) belum terdaftar di Master VHP.
-- Atomik: bila jumlah properti <> 1 atau kode VHP target tidak ada di vhp_master_items, seluruh transaksi dibatalkan.
begin;

do $$
declare
  v_map constant text[][] := array[
    ['bar',     'BRW-GILBEYS-GIN',    '2201058'],
    ['bar',     'BRW-SPRITE-SLIM',    '2200008'],
    ['dbc',     'DCW-BAWANG-MERAH',   '1104002'],
    ['dbc',     'DCW-SYRUP-MONIN-GR', '2201202'],
    ['hk',      'HKW-SEPATU-BOOTS-1', '3317014'],
    ['sg_food', 'SFW-TUNA-CAN',       '1108010']
  ];
  v_prop uuid;
  v_prop_count int;
  v_rec record;
  v_master record;
  v_existing_id uuid;
  v_store text;
  v_period date := '2026-12-01';
begin
  select count(distinct i.property_id), min(i.property_id::text)::uuid
  into v_prop_count, v_prop
  from public.sheet_hk_items i
  join unnest(v_map[:][1:1], v_map[:][2:2]) as t(store, temp_code)
    on i.store = t.store and i.item_code = t.temp_code
  where i.period_month = v_period;

  if v_prop_count <> 1 or v_prop is null then
    raise exception 'Diharapkan tepat 1 property_id, ditemukan %; dibatalkan', v_prop_count;
  end if;

  for v_store in
    select distinct t.store
    from unnest(v_map[:][1:1]) as t(store)
    order by t.store asc
  loop
    perform pg_advisory_xact_lock(hashtext('sheet_sync:' || v_store || ':' || v_prop::text));
  end loop;

  for v_rec in
    select i.*, t.vhp_code
    from public.sheet_hk_items i
    join unnest(v_map[:][1:1], v_map[:][2:2], v_map[:][3:3]) as t(store, temp_code, vhp_code)
      on i.store = t.store and i.item_code = t.temp_code
    where i.property_id = v_prop
      and i.period_month = v_period
    order by i.store asc, i.item_code asc
    for update of i
  loop
    select item_code, item_name, unit, content, vk_preis, ek_letzter
    into v_master
    from public.vhp_master_items
    where property_id = v_prop
      and item_code = v_rec.vhp_code
    limit 1;

    if not found then
      raise exception 'Kode VHP target % tidak ditemukan di vhp_master_items; dibatalkan', v_rec.vhp_code;
    end if;

    -- Pindahkan pergerakan & transfer ke kode resmi VHP
    update public.sheet_hk_movements
    set item_code = v_master.item_code
    where property_id = v_prop
      and store = v_rec.store
      and period_month = v_period
      and item_code = v_rec.item_code;

    update public.sheet_stock_transfers
    set item_code = v_master.item_code,
        item_name = v_master.item_name
    where property_id = v_prop
      and period_month = v_period
      and (from_store = v_rec.store or to_store = v_rec.store)
      and item_code = v_rec.item_code;

    select id into v_existing_id
    from public.sheet_hk_items
    where property_id = v_prop
      and store = v_rec.store
      and period_month = v_period
      and item_code = v_master.item_code
    limit 1;

    if v_existing_id is not null then
      -- Kode resmi VHP sudah ada di gudang ini: gabungkan saldo awal lalu hapus baris duplikat kode sementara
      update public.sheet_hk_items
      set stock_awal = coalesce(stock_awal, 0) + coalesce(v_rec.stock_awal, 0),
          version = version + 1,
          updated_at = now()
      where id = v_existing_id;

      delete from public.sheet_hk_items where id = v_rec.id;
    else
      update public.sheet_hk_items
      set item_code = v_master.item_code,
          item_name = v_master.item_name,
          unit = coalesce(v_master.unit, unit),
          content = coalesce(v_master.content, content),
          average_price = coalesce(nullif(v_master.vk_preis, 0), average_price),
          last_price = coalesce(nullif(v_master.ek_letzter, 0), last_price),
          version = version + 1,
          updated_at = now()
      where id = v_rec.id;
    end if;

    perform public._append_sheet_audit_log(
      v_prop, 'stock', v_rec.store, v_period::text, 'item_update', 'item', v_rec.id::text,
      v_master.item_code, v_master.item_name,
      'Migrasi kode sementara ' || v_rec.item_code || ' ke kode resmi VHP ' || v_master.item_code,
      'Audit kode sementara VHP 13 Des 2026',
      jsonb_build_object('item_code', v_rec.item_code, 'item_name', v_rec.item_name),
      jsonb_build_object('item_code', v_master.item_code, 'item_name', v_master.item_name),
      'system:vhp-code-audit');
  end loop;

  for v_store in
    select distinct t.store
    from unnest(v_map[:][1:1]) as t(store)
    order by t.store asc
  loop
    perform public.recalc_web_stock_month(v_prop, v_store, v_period);
  end loop;
end $$;

-- Pemeriksaan pasca migrasi
select store, item_code, item_name, stock_awal, stock_akhir
from public.sheet_hk_items
where period_month = '2026-12-01'
  and item_code in ('2201058', '2200008', '1104002', '2201202', '3317014', '1108010')
order by store, item_code;

commit;
