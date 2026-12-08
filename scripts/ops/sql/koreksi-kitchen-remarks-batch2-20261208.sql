-- Koreksi khusus Main Kitchen (PDF Batch 2, Hal. 29-35, Material & Engineering): ikut kolom Remarks sesuai konfirmasi Hera & pemilik (8 Des 2026).
-- Hanya menyentuh barang Material (3xxx) dan Engineering (4xxx) di store 'kitchen' bulan 2026-12-01; 203 barang Food (1xxx) tidak disentuh.
-- Total perubahan: 107 barang (angka Remarks berbeda + Remarks 'X' = 0).

do $$
declare
  v_prop uuid;
  v_n int;
  v_updated int;
begin
  set local lock_timeout = '5s';

  select min(property_id::text)::uuid, count(distinct property_id) into v_prop, v_n
  from public.sheet_hk_items
  where period_month = date '2026-12-01';
  if v_n <> 1 then
    raise exception 'Data stok Desember 2026 berisi % properti; berhenti.', v_n;
  end if;

  with vals(item_code, new_qty) as (values
    ('3321230', 0::numeric), -- Hal 29#1 Alat Label Harga 1 Baris: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321425', 0::numeric), -- Hal 29#2 Alat Potong Roti (Bread Slicer): Remarks=X -> 0 (sebelumnya Act=1)
    ('3317024', 8::numeric), -- Hal 29#5 Apron: Remarks=8 (sebelumnya Act=13)
    ('3321028', 3::numeric), -- Hal 29#7 Bak Atum: Remarks=3 (sebelumnya Act=4)
    ('3321427', 1::numeric), -- Hal 29#9 Bakul Nasi Bambu Diameter 40 cm: Remarks=1 (sebelumnya Act=2)
    ('3321215', 0::numeric), -- Hal 29#21 Blender Chopper HR 2939 PHILIPS: Remarks=X -> 0 (sebelumnya Act=1)
    ('3330063', 0::numeric), -- Hal 29#22 Blender MIYAKO: Remarks=X -> 0 (sebelumnya Act=1)
    ('3329035', 1::numeric), -- Hal 29#23 Blender PHILIPS: Remarks=1 (sebelumnya Act=2)
    ('3321276', 18::numeric), -- Hal 29#28 Bowl Melamin JMD 04: Remarks=18 (sebelumnya Act=20)
    ('3321295', 7::numeric), -- Hal 29#30 Bowl Melamin S160: Remarks=7 (sebelumnya Act=6)
    ('3304033', 50::numeric), -- Hal 29#37 Box Mika 22 x 22: Remarks=50 (sebelumnya Act=kosong)
    ('3304032', 50::numeric), -- Hal 29#38 Box Nasi 22 x22: Remarks=50 (sebelumnya Act=kosong)
    ('3304130', 50::numeric), -- Hal 29#39 Box Nasi uk. 18cm x 18cm: Remarks=50 (sebelumnya Act=kosong)
    ('3321320', 13::numeric), -- Hal 29#40 BOX P2 LIONSTAR: Remarks=13 (sebelumnya Act=18)
    ('3314024', 2::numeric), -- Hal 29#41 Box Styrofoam 34 x 25: Remarks=2 (sebelumnya Act=3)
    ('3321011', 21::numeric), -- Hal 29#46 Cetakan Agar - Agar: Remarks=21 (sebelumnya Act=24)
    ('3321374', 1::numeric), -- Hal 29#48 Cetakan Martabak uk. 18cm: Remarks=1 (sebelumnya Act=2)
    ('3321107', 0::numeric), -- Hal 29#49 Cetakan Nasi: Remarks=X -> 0 (sebelumnya Act=3)
    ('3321350', 0::numeric), -- Hal 29#50 Cetakan Nasi Bento Onigiri: Remarks=X -> 0 (sebelumnya Act=5)
    ('3321411', 0::numeric), -- Hal 29#52 Cetakan Siomay: Remarks=X -> 0 (sebelumnya Act=32)
    ('3321409', 0::numeric), -- Hal 29#53 Cetakan Tumpeng 18cm: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321449', 16::numeric), -- Hal 30#3 Container Box uk. 1.5: Remarks=16 (sebelumnya Act=28)
    ('3321450', 3::numeric), -- Hal 30#4 Container Box uk. 2.5: Remarks=3 (sebelumnya Act=13)
    ('3321451', 19::numeric), -- Hal 30#5 Container Box uk. 8: Remarks=19 (sebelumnya Act=27)
    ('3330015', 3::numeric), -- Hal 30#6 Container Plastik: Remarks=3 (sebelumnya Act=4)
    ('3999168', 0::numeric), -- Hal 30#13 Dispenser Air 3 Keran SANEX: Remarks=X -> 0 (sebelumnya Act=1)
    ('3303075', 1::numeric), -- Hal 30#14 Dust Pan (Pengki) HOYA: Remarks=1 (sebelumnya Act=2)
    ('3321109', 3::numeric), -- Hal 30#26 Gas Hi-Cook: Remarks=3 (sebelumnya Act=6)
    ('3321261', 2::numeric), -- Hal 30#27 Gas Tourch: Remarks=2 (sebelumnya Act=4)
    ('3321453', 0::numeric), -- Hal 30#30 Gelas Ukur 3 Liter: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321229', 0::numeric), -- Hal 30#34 Grill Portable t.50cm l.45cm tb.25cm: Remarks=X -> 0 (sebelumnya Act=2)
    ('3306151', 0::numeric), -- Hal 30#35 Gunting: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321386', 0::numeric), -- Hal 30#36 Hand Blender HBS7600W: Remarks=X -> 0 (sebelumnya Act=1)
    ('3999177', 0::numeric), -- Hal 30#38 Hansaplast Roll: Remarks=X -> 0 (sebelumnya Act=1)
    ('3315012', 0::numeric), -- Hal 30#39 Horden Kerang Putih: Remarks=X -> 0 (sebelumnya Act=1)
    ('3999272', 0::numeric), -- Hal 30#42 Ice Gel/ Thermafreeze: Remarks=X -> 0 (sebelumnya Act=4)
    ('3321385', 0::numeric), -- Hal 30#43 Juicer Manual Stainless Steel: Remarks=X -> 0 (sebelumnya Act=1)
    ('3304132', 3::numeric), -- Hal 30#44 Kantong Plastik Anti Panas 12x25cm: Remarks=3 (sebelumnya Act=31)
    ('3304133', 3::numeric), -- Hal 30#45 Kantong Plastik Anti Panas 20x35cm: Remarks=3 (sebelumnya Act=36)
    ('3321393', 0::numeric), -- Hal 30#47 Keren No.4: Remarks=X -> 0 (sebelumnya Act=6)
    ('3321410', 1::numeric), -- Hal 30#49 Klakat Dimsum Stainless uk. 32cm: Remarks=1 (sebelumnya Act=2)
    ('3321364', 0::numeric), -- Hal 31#5 Lock and Lock 1.8 L: Remarks=X -> 0 (sebelumnya Act=3)
    ('3321015', 1::numeric), -- Hal 31#7 Loyang Bulat 22 Cm: Remarks=1 (sebelumnya Act=34)
    ('3321110', 1::numeric), -- Hal 31#9 loyang Kotak 34 x 34 cm: Remarks=1 (sebelumnya Act=3)
    ('3321013', 3::numeric), -- Hal 31#12 Loyang Pie Ukuran 24 Cm: Remarks=3 (sebelumnya Act=4)
    ('3321012', 1::numeric), -- Hal 31#13 Loyang Pie Ukuran 26 Cm: Remarks=1 (sebelumnya Act=2)
    ('3304180', 100::numeric), -- Hal 31#17 Lunch Box Small: Remarks=100 (sebelumnya Act=160)
    ('3321443', 0::numeric), -- Hal 31#18 Magic Com MIYAKO 2 Liter: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321395', 0::numeric), -- Hal 31#22 Mangkuk Kura-Kura 4 inch: Remarks=X -> 0 (sebelumnya Act=5)
    ('3321398', 10::numeric), -- Hal 31#23 Mangkuk Segi Lismas 7 inch: Remarks=10 (sebelumnya Act=16)
    ('3305017', 1::numeric), -- Hal 31#24 Material Request Form 3 Ply: Remarks=1 (sebelumnya Act=kosong)
    ('3314002', 0::numeric), -- Hal 31#25 Mawar Kompor: Remarks=X -> 0 (sebelumnya Act=1)
    ('3322059', 0::numeric), -- Hal 31#26 Measuring Jug 2 Ltr: Remarks=X -> 0 (sebelumnya Act=1)
    ('3322058', 0::numeric), -- Hal 31#27 Measuring Jug 500ml: Remarks=X -> 0 (sebelumnya Act=1)
    ('3303015', 0::numeric), -- Hal 31#29 Mop Refill / Kain Pel Ref: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321397', 0::numeric), -- Hal 31#32 Oriental Bowl with Cover ONIX: Remarks=X -> 0 (sebelumnya Act=3)
    ('3321117', 1::numeric), -- Hal 31#42 Panggangan Ikan: Remarks=1 (sebelumnya Act=3)
    ('3306197', 0::numeric), -- Hal 31#43 Papan Jalan: Remarks=X -> 0 (sebelumnya Act=8)
    ('3321072', 1::numeric), -- Hal 31#44 Parutan: Remarks=1 (sebelumnya Act=3)
    ('3321159', 2::numeric), -- Hal 31#45 Parutan (4 Way Grater) SUNNEX: Remarks=2 (sebelumnya Act=3)
    ('3321166', 0::numeric), -- Hal 31#46 Pastry Brush 30 cm PADERNO: Remarks=X -> 0 (sebelumnya Act=4)
    ('3304081', 1::numeric), -- Hal 31#48 Pemantik Api Kompor: Remarks=1 (sebelumnya Act=2)
    ('3321073', 0::numeric), -- Hal 31#52 Piller: Remarks=X -> 0 (sebelumnya Act=1)
    ('3314012', 3::numeric), -- Hal 31#53 Piping Bag: Remarks=3 (sebelumnya Act=4)
    ('3321441', 0::numeric), -- Hal 32#1 Pisau 41 TRIMOTINA: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321440', 0::numeric), -- Hal 32#2 Pisau 81 TRIMOTINA: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321105', 0::numeric), -- Hal 32#3 Pisau Blender: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321353', 0::numeric), -- Hal 32#6 Pisau Dapur Sushi Sashimi YING GUNS: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321351', 0::numeric), -- Hal 32#7 Pisau Dapur Sushi YING GUNS: Remarks=X -> 0 (sebelumnya Act=1)
    ('3303092', 2::numeric), -- Hal 32#11 Plastik 15 x 30 (1kg): Remarks=2 (sebelumnya Act=23)
    ('3303004', 1::numeric), -- Hal 32#12 Plastik Sampah ( 90 X 120 ): Remarks=1 (sebelumnya Act=16)
    ('3303130', 0::numeric), -- Hal 32#13 Plastik Sampah Hitam 40 x 60: Remarks=X -> 0 (sebelumnya Act=1)
    ('3303101', 1::numeric), -- Hal 32#14 Plastik Sampah Hitam 50 x 60: Remarks=1 (sebelumnya Act=9)
    ('3303027', 1::numeric), -- Hal 32#15 Plastik Wrap: Remarks=1 (sebelumnya Act=2)
    ('3321376', 100::numeric), -- Hal 32#16 Plastik Ziplock uk. 40 x 30: Remarks=100 (sebelumnya Act=155)
    ('3306262', 0::numeric), -- Hal 32#21 Pulpen Tali: Remarks=X -> 0 (sebelumnya Act=kosong)
    ('3321236', 1::numeric), -- Hal 32#24 RANGKA KOMPOR MAWAR T.80CM: Remarks=1 (sebelumnya Act=2)
    ('3329038', 0::numeric), -- Hal 32#30 Rubber Kitchen Mat RUBBERMAID: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321218', 0::numeric), -- Hal 32#33 Sapu Kuali: Remarks=X -> 0 (sebelumnya Act=2)
    ('3321280', 2::numeric), -- Hal 32#36 Saringan Minyak 17cm: Remarks=2 (sebelumnya Act=5)
    ('3321412', 0::numeric), -- Hal 32#38 Saringan Minyak 30 cm: Remarks=X -> 0 (sebelumnya Act=4)
    ('3321442', 0::numeric), -- Hal 32#39 Saringan Parabola 32 cm: Remarks=X -> 0 (sebelumnya Act=5)
    ('3321422', 0::numeric), -- Hal 32#41 Saringan Tepung Plastik Diameter 20cm: Remarks=X -> 0 (sebelumnya Act=1)
    ('3999178', 0::numeric), -- Hal 32#43 Sarung Tangan Karet: Remarks=X -> 0 (sebelumnya Act=2)
    ('3328115', 0::numeric), -- Hal 32#44 Sarung Tangan Plastik: Remarks=X -> 0 (sebelumnya Act=3)
    ('3323057', 0::numeric), -- Hal 32#47 Sauce Dish Double Melamin: Remarks=X -> 0 (sebelumnya Act=44)
    ('3304159', 0::numeric), -- Hal 32#48 Sauce Dish Plastik Take Away: Remarks=X -> 0 (sebelumnya Act=kosong)
    ('3321462', 0::numeric), -- Hal 32#49 Sauce Pan 18cm Grey Marble Series ESSE: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321361', 0::numeric), -- Hal 32#51 Scrapper/ Dough Cutter Stainless 15cm: Remarks=X -> 0 (sebelumnya Act=3)
    ('3317014', 0::numeric), -- Hal 32#52 Sepatu Bot: Remarks=X -> 0 (sebelumnya Act=2)
    ('3303019', 1::numeric), -- Hal 33#5 Sorokan Air: Remarks=1 (sebelumnya Act=2)
    ('3330038', 2::numeric), -- Hal 33#9 Spatula Silikon: Remarks=2 (sebelumnya Act=4)
    ('3330020', 2::numeric), -- Hal 33#10 Spatula Wooden: Remarks=2 (sebelumnya Act=5)
    ('3303014', 1::numeric), -- Hal 33#17 Stick Mop / Kain Pel Komp: Remarks=1 (sebelumnya Act=2)
    ('3330024', 0::numeric), -- Hal 33#22 Sushi Roller: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321042', 0::numeric), -- Hal 33#23 Tabung Gas 16 Kg: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321043', 2::numeric), -- Hal 33#24 Tabung Gas 50 Kg: Remarks=2 (sebelumnya Act=1)
    ('3321262', 0::numeric), -- Hal 33#34 Teflon Kotak 13 x 18 cm YOSHIKAWA: Remarks=X -> 0 (sebelumnya Act=1)
    ('3321391', 2::numeric), -- Hal 33#44 Timbangan Buah Digital 40Kg: Remarks=2 (sebelumnya Act=1)
    ('3314022', 1::numeric), -- Hal 33#46 Tissue Cooking Towel 3'5 PASEO: Remarks=1 (sebelumnya Act=3)
    ('3304177', 0::numeric), -- Hal 33#47 Tissue Facial 1Kg: Remarks=X -> 0 (sebelumnya Act=1)
    ('3317023', 0::numeric), -- Hal 33#50 Uniform Cook (Baju Koki): Remarks=X -> 0 (sebelumnya Act=23)
    ('4460003', 1.5::numeric), -- Hal 35#2 Gas Lpg Elpiji 50 Kg: Remarks=1,5 (sebelumnya Act=2.5)
    ('4452490', 0::numeric), -- Hal 35#3 Kepala Charger merk ROBOT: Remarks=X -> 0 (sebelumnya Act=1)
    ('4452517', 0::numeric), -- Hal 35#5 Kipas Angin 18 Inch MASPION: Remarks=X -> 0 (sebelumnya Act=2)
    ('4451237', 0::numeric), -- Hal 35#7 Mesin Press Plastik: Remarks=X -> 0 (sebelumnya Act=1)
    ('4452533', 0::numeric) -- Hal 35#8 Perangkap Serangga/Lalat Elektrik USB: Remarks=X -> 0 (sebelumnya Act=1)
  )
  update public.sheet_hk_items i
  set stock_awal = v.new_qty,
      version = i.version + 1,
      updated_at = now()
  from vals v
  where i.property_id = v_prop
    and i.store = 'kitchen'
    and i.period_month = date '2026-12-01'
    and i.item_code = v.item_code;

  get diagnostics v_updated = row_count;
  if v_updated <> 107 then
    raise exception 'Jumlah baris kitchen yang diperbarui (%) tidak sama dengan 107; dibatalkan.', v_updated;
  end if;

  perform public.recalc_web_stock_month(v_prop, 'kitchen', date '2026-12-01');
end $$;
