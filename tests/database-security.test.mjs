import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

// Real PostgreSQL engine, simulated Supabase-owned schemas. This tests SQL/RLS,
// not successful Supabase HTTP authentication or the deployed GoTrue version.
test("migraciones y permisos en PostgreSQL local", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    -- Model Supabase projects that inherit broad public-schema relation grants.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, phone text, encrypted_password text, raw_app_meta_data jsonb default '{}'::jsonb);
    create table auth.sessions (id uuid primary key, user_id uuid references auth.users(id) on delete cascade, created_at timestamptz default clock_timestamp(), not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth, storage, public to anon, authenticated, service_role;
    grant execute on function auth.jwt(), auth.uid() to authenticated;
    create table storage.buckets (id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    grant select,insert,update,delete on storage.objects to authenticated;
  `);
  for (const file of [
    "202610130001_stage2.sql",
    "202610130002_avatars.sql",
    "202610130003_admin_password.sql",
    "202610130004_server_avatar_reads.sql",
    "202610300001_birthdays.sql",
    "202610300002_voting.sql",
    "202610300003_activities.sql",
    "202610300004_flexible_username.sql",
    "202611020001_coffee.sql",
    "202611020002_live_updates.sql",
    "202611020003_secure_directory_views.sql",
    "202611020004_consent.sql",
    "202611050001_announcements.sql",
    "202611050002_performance_indexes.sql",
    "202612100001_office_timezone.sql",
    "202612100002_celebration_images.sql",
  ])
    await db.exec(
      await readFile(
        new URL(`../supabase/migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  async function account(username, role = "employee", birth = {}) {
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        "insert into auth.users(id,email,encrypted_password) values($1,$2,'native-test-hash')",
        [id, `${id.replaceAll("-", "")}@auth.dircom.invalid`],
      );
      await tx.query(
        "update auth.users set raw_app_meta_data=$2::jsonb where id=$1",
        [
          id,
          JSON.stringify({
            dircom_profile: {
              username,
              first_name: "Persona",
              last_name: username,
              role,
              ...birth,
            },
          }),
        ],
      );
    });
    return id;
  }
  async function session(id) {
    const sid = randomUUID();
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [
      sid,
      id,
    ]);
    return sid;
  }
  async function asUser(id, sid, fn) {
    await db.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({
        sub: id,
        session_id: sid,
        role: "authenticated",
        user_metadata: { role: "admin" },
      }),
    ]);
    await db.exec("set role authenticated");
    try {
      return await fn();
    } finally {
      await db.exec("reset role");
    }
  }
  const root = await account("administrador", "admin"),
    emp = await account("empleado"),
    other = await account("colega");
  let sid = await session(emp);

  await t.test("imágenes de cumpleaños: bucket privado y acceso a archivos exclusivo del backend", async () => {
    const bucket = (await db.query("select name, public, file_size_limit, allowed_mime_types from storage.buckets where id='imagenes-cumpleanos'")).rows[0];
    assert.equal(bucket.name, "Imagenes cumpleaños");
    assert.equal(bucket.public, false);
    assert.equal(Number(bucket.file_size_limit), 3145728);
    assert.deepEqual(bucket.allowed_mime_types, ["image/webp"]);
    const object = (await db.query("insert into storage.objects(bucket_id,name) values('imagenes-cumpleanos','private-test.webp') returning id")).rows[0];
    try {
      await asUser(emp, sid, async () => {
        assert.equal((await db.query("select * from storage.objects where bucket_id='imagenes-cumpleanos'")).rows.length, 0);
        await assert.rejects(db.query("insert into storage.objects(bucket_id,name) values('imagenes-cumpleanos','forged.webp')"));
        assert.equal((await db.query("update storage.objects set name='replaced.webp' where id=$1 returning id", [object.id])).rows.length, 0);
        assert.equal((await db.query("delete from storage.objects where id=$1 returning id", [object.id])).rows.length, 0);
      });
    } finally {
      await db.query("delete from storage.objects where id=$1", [object.id]);
    }
  });

  await t.test("la fecha de entrega predeterminada usa Santo Domingo incluso con otra zona de sesión", async () => {
    await db.exec("set time zone 'Asia/Tokyo'");
    try {
      const definition = await db.query(`
        select pg_get_expr(d.adbin, d.adrelid) as expression
        from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
        where d.adrelid = 'public.coffee_deliveries'::regclass and a.attname = 'delivery_date'
      `);
      assert.match(definition.rows[0].expression, /America\/Santo_Domingo/);
      await db.transaction(async (tx) => {
        const result = await tx.query(`
          insert into public.coffee_deliveries(employee_id, registered_by)
          values ($1, $2)
          returning id, delivery_date::text, (current_timestamp at time zone 'America/Santo_Domingo')::date::text as expected
        `, [emp, root]);
        assert.equal(result.rows[0].delivery_date, result.rows[0].expected);
        await tx.query("delete from public.coffee_deliveries where id = $1", [result.rows[0].id]);
      });
    } finally {
      await db.exec("set time zone 'UTC'");
    }
  });

  await t.test(
    "alta atómica de Auth y perfil, sin payload de perfil en metadata final",
    async () => {
      const row = await db.query(
        "select p.role,u.raw_app_meta_data from public.profiles p join auth.users u on u.id=p.id where p.id=$1",
        [emp],
      );
      assert.equal(row.rows[0].role, "employee");
      assert.deepEqual(row.rows[0].raw_app_meta_data, {});
    },
  );
  await t.test("username duplicado revierte también la fila Auth", async () => {
    const before = (await db.query("select count(*)::int as n from auth.users"))
      .rows[0].n;
    await assert.rejects(account("empleado"));
    assert.equal(
      (await db.query("select count(*)::int as n from auth.users")).rows[0].n,
      before,
    );
  });
  await t.test("no se crean administradores duplicados", async () => {
    await assert.rejects(account("otro.admin", "admin"));
  });
  await t.test(
    "restricciones de cumpleaños rechazan fechas incompletas o imposibles",
    async () => {
      for (const birth of [
        { birthday_day: 31, birthday_month: 4 },
        { birthday_day: 30, birthday_month: 2 },
        { birthday_day: 2 },
        { birthday_month: 5 },
      ])
        await assert.rejects(
          account("fecha" + randomUUID().slice(0, 8), "employee", birth),
        );
      await account("bisiesto", "employee", {
        birthday_day: 29,
        birthday_month: 2,
      });
    },
  );
  await t.test(
    "anon no puede consultar perfiles ni resolver usuarios",
    async () => {
      await db.exec("set role anon");
      try {
        await assert.rejects(db.query("select id from public.profiles"));
        await assert.rejects(
          db.query("select public.dircom_resolve_username('empleado')"),
        );
      } finally {
        await db.exec("reset role");
      }
    },
  );
  await t.test(
    "empleado lee directorio público interno, no columnas privadas",
    async () =>
      asUser(emp, sid, async () => {
        assert.ok(
          (await db.query("select * from public.employee_directory")).rows
            .length >= 3,
        );
        await assert.rejects(
          db.query("select username,role,is_active from public.profiles"),
        );
        const own = await db.query("select * from public.dircom_my_profile()");
        assert.equal(own.rows.length, 1);
        assert.equal(own.rows[0].id, emp);
        assert.equal(own.rows[0].role, "employee");
      }),
  );
  await t.test(
    "empleado no puede escribir perfiles ni permisos, ni emitir autorización de contraseña",
    async () =>
      asUser(emp, sid, async () => {
        await assert.rejects(
          db.query("update public.profiles set role='admin' where id=$1", [
            emp,
          ]),
        );
        await assert.rejects(
          db.query(
            "update public.profiles set first_name='Otra persona' where id=$1",
            [other],
          ),
        );
        await assert.rejects(
          db.query("delete from public.profiles where id=$1", [other]),
        );
        await assert.rejects(
          db.query("select public.dircom_issue_password_update($1)", [emp]),
        );
      }),
  );
  await t.test(
    "administrador principal no se desactiva ni elimina; el role es inmutable",
    async () => {
      await assert.rejects(
        db.query("update public.profiles set is_active=false where id=$1", [
          root,
        ]),
      );
      await assert.rejects(
        db.query("delete from auth.users where id=$1", [root]),
      );
      await assert.rejects(
        db.query("update public.profiles set role='admin' where id=$1", [emp]),
      );
    },
  );
  await t.test(
    "contraseña del administrador: permiso exclusivo del backend y sesión revocada",
    async () => {
      const oldSession = await session(root);
      await asUser(root, oldSession, async () => {
        await assert.rejects(
          db.query("select public.dircom_issue_admin_password_update($1)", [
            root,
          ]),
        );
      });
      await asUser(emp, sid, async () => {
        await assert.rejects(
          db.query("select public.dircom_issue_admin_password_update($1)", [
            root,
          ]),
        );
      });
      await db.exec("set role service_role");
      let nonce;
      try {
        await assert.rejects(
          db.query("select public.dircom_issue_admin_password_update($1)", [
            emp,
          ]),
        );
        nonce = (
          await db.query(
            "select public.dircom_issue_admin_password_update($1) as nonce",
            [root],
          )
        ).rows[0].nonce;
      } finally {
        await db.exec("reset role");
      }
      await db.transaction(async (tx) => {
        await tx.query(
          "update auth.users set encrypted_password='panel-native-root' where id=$1",
          [root],
        );
        await tx.query(
          "update auth.users set raw_app_meta_data=jsonb_build_object('dircom_password_nonce',$2::text) where id=$1",
          [root, nonce],
        );
      });
      await asUser(root, oldSession, async () => {
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          0,
        );
      });
      assert.equal(
        (
          await db.query(
            "select encrypted_password from auth.users where id=$1",
            [emp],
          )
        ).rows[0].encrypted_password,
        "native-test-hash",
      );
    },
  );
  await t.test(
    "recuperación principal requiere permiso SQL y revoca la sesión antigua",
    async () => {
      const rootSession = await session(root);
      await assert.rejects(
        db.query("select public.dircom_issue_password_update($1)", [root]),
      );
      await assert.rejects(
        db.query(
          "update auth.users set encrypted_password='unpermitted-root' where id=$1",
          [root],
        ),
      );
      const permit = (
        await db.query(`
        insert into dircom_private.password_updates (user_id, nonce, expires_at)
        select user_id, gen_random_uuid(), clock_timestamp() + interval '3 minutes'
        from dircom_private.primary_administrator
        on conflict (user_id) do update
        set nonce = excluded.nonce, expires_at = excluded.expires_at
        returning user_id, nonce
      `)
      ).rows[0];
      assert.equal(permit.user_id, root);
      await db.transaction(async (tx) => {
        await tx.query(
          "update auth.users set encrypted_password='recovered-native-root' where id=$1",
          [root],
        );
        await tx.query(
          "update auth.users set raw_app_meta_data=jsonb_build_object('dircom_password_nonce',$2::text) where id=$1",
          [root, permit.nonce],
        );
      });
      await asUser(root, rootSession, async () => {
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          0,
        );
      });
      await asUser(root, await session(root), async () => {
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows[0]
            .role,
          "admin",
        );
      });
      assert.equal(
        (
          await db.query(
            "select * from dircom_private.password_updates where user_id=$1",
            [root],
          )
        ).rows.length,
        0,
      );
    },
  );
  await t.test(
    "cuenta desactivada pierde acceso incluso con JWT y sesión previos",
    async () => {
      await db.query("update public.profiles set is_active=false where id=$1", [
        emp,
      ]);
      await asUser(emp, sid, async () => {
        assert.equal(
          (await db.query("select * from public.employee_directory")).rows
            .length,
          0,
        );
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          0,
        );
      });
      assert.equal(
        (
          await db.query(
            "select public.dircom_resolve_username('empleado') as id",
          )
        ).rows[0].id,
        null,
      );
    },
  );
  await t.test(
    "reactivar no restaura sesiones viejas; una sesión nueva funciona",
    async () => {
      await db.query("update public.profiles set is_active=true where id=$1", [
        emp,
      ]);
      await asUser(emp, sid, async () =>
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          0,
        ),
      );
      sid = await session(emp);
      await asUser(emp, sid, async () =>
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          1,
        ),
      );
    },
  );
  await t.test(
    "contraseña sin nonce administrativo no se puede cambiar",
    async () => {
      await assert.rejects(
        db.query(
          "update auth.users set encrypted_password='unauthorized' where id=$1",
          [emp],
        ),
      );
      assert.equal(
        (
          await db.query(
            "select encrypted_password from auth.users where id=$1",
            [emp],
          )
        ).rows[0].encrypted_password,
        "native-test-hash",
      );
    },
  );
  await t.test(
    "contraseña autorizada: orden real password primero, metadata después, y revocación",
    async () => {
      const nonce = (
        await db.query(
          "select public.dircom_issue_password_update($1) as nonce",
          [emp],
        )
      ).rows[0].nonce;
      await db.transaction(async (tx) => {
        await tx.query(
          "update auth.users set encrypted_password='new-native-hash' where id=$1",
          [emp],
        );
        await tx.query(
          "update auth.users set raw_app_meta_data=jsonb_build_object('dircom_password_nonce',$2::text) where id=$1",
          [emp, nonce],
        );
      });
      await asUser(emp, sid, async () =>
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          0,
        ),
      );
      sid = await session(emp);
      await asUser(emp, sid, async () =>
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          1,
        ),
      );
      assert.deepEqual(
        (
          await db.query(
            "select raw_app_meta_data from auth.users where id=$1",
            [emp],
          )
        ).rows[0].raw_app_meta_data,
        {},
      );
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.query(
            "update auth.users set encrypted_password='replayed' where id=$1",
            [emp],
          );
          await tx.query(
            "update auth.users set raw_app_meta_data=jsonb_build_object('dircom_password_nonce',$2::text) where id=$1",
            [emp, nonce],
          );
        }),
      );
    },
  );
  await t.test("identidad técnica de correo es inmutable", async () => {
    await assert.rejects(
      db.query(
        "update auth.users set email='personal@example.test' where id=$1",
        [emp],
      ),
    );
  });
  await t.test(
    "sesión eliminada pierde acceso antes de expirar el JWT",
    async () => {
      const temporary = await session(emp);
      await db.query("delete from auth.sessions where id=$1", [temporary]);
      await asUser(emp, temporary, async () =>
        assert.equal(
          (await db.query("select * from public.dircom_my_profile()")).rows
            .length,
          0,
        ),
      );
    },
  );
  await t.test(
    "bucket privado: lectura y escritura de archivos solo desde el backend",
    async () => {
      const path = `${other}/${randomUUID()}.webp`,
        oldPath = `${other}/${randomUUID()}.webp`;
      await db.query("update public.profiles set avatar_path=$2 where id=$1", [
        other,
        path,
      ]);
      await db.query(
        "insert into storage.objects(bucket_id,name) values('dircom-avatars',$1),('dircom-avatars',$2)",
        [path, oldPath],
      );
      assert.equal(
        (
          await db.query(
            "select public from storage.buckets where id='dircom-avatars'",
          )
        ).rows[0].public,
        false,
      );
      await asUser(emp, sid, async () => {
        assert.equal(
          (await db.query("select * from storage.objects")).rows.length,
          0,
        );
        await assert.rejects(
          db.query(
            "insert into storage.objects(bucket_id,name) values('dircom-avatars','forged')",
          ),
        );
      });
      await db.query("update public.profiles set is_active=false where id=$1", [
        other,
      ]);
      await asUser(emp, sid, async () =>
        assert.equal(
          (await db.query("select * from storage.objects")).rows.length,
          0,
        ),
      );
    },
  );
  await t.test(
    "limitador persiste y rechaza el noveno intento del mismo usuario",
    async () => {
      for (let i = 0; i < 8; i++)
        assert.equal(
          (
            await db.query(
              "select public.dircom_consume_login_budget($1) as allowed",
              [["account:test", "ip:test", "global"]],
            )
          ).rows[0].allowed,
          true,
        );
      assert.equal(
        (
          await db.query(
            "select public.dircom_consume_login_budget($1) as allowed",
            [["account:test", "ip:test", "global"]],
          )
        ).rows[0].allowed,
        false,
      );
    },
  );
  await t.test(
    "celebraciones de cumpleanos: lectura para miembros activos y escritura protegida",
    async () => {
      const emp1 = await account("bday1");
      const sid1 = await session(emp1);
      const emp2 = await account("bday2");
      const celId = randomUUID();
      await db.query(
        "insert into public.birthday_celebrations(id, employee_id, title, invitation, starts_at, location) values($1, $2, 'Festejo bday2', 'Invitacion test', now() + interval '2 days', 'Oficina')",
        [celId, emp2],
      );
      await asUser(emp1, sid1, async () => {
        const rows = (await db.query("select * from public.birthday_celebrations")).rows;
        assert.equal(rows.length, 1);
        assert.equal(rows[0].title, "Festejo bday2");
        await assert.rejects(
          db.query(
            "insert into public.birthday_celebrations(employee_id, title, invitation, starts_at, location) values($1, 'Hacked', 'Hack', now(), 'Nowhere')",
            [emp1],
          ),
        );
      });
      // Inactive employee celebration is hidden
      await db.query("update public.profiles set is_active=false where id=$1", [emp2]);
      await asUser(emp1, sid1, async () => {
        const rows = (await db.query("select * from public.birthday_celebrations")).rows;
        assert.equal(rows.length, 0);
      });
    },
  );
  await t.test(
    "votacion semanal: voto unico, anonimo, sin auto-voto ni participacion de admin",
    async () => {
      const adminRow = (
        await db.query(
          "select id from public.profiles where role = 'admin' limit 1",
        )
      ).rows[0];
      const adminId = adminRow.id;
      const adminSid = await session(adminId);
      const voter1 = await account("voter1");
      const voter1Sid = await session(voter1);
      const voter2 = await account("voter2");
      const voter2Sid = await session(voter2);
      const roundId = randomUUID();

      // Create an open voting round of 15 minutes
      await db.query(
        "insert into public.voting_rounds(id, title, week_label, status, opens_at, closes_at) values($1, 'Empleado de la semana', 'Semana 1', 'open', now(), now() + interval '15 minutes')",
        [roundId],
      );

      // 1. voter1 votes for voter2: success
      await asUser(voter1, voter1Sid, async () => {
        const res = await db.query(
          "select dircom_private.cast_vote($1, $2) as voted",
          [roundId, voter2],
        );
        assert.equal(res.rows[0].voted, true);
      });

      // 2. voter1 tries to vote again in the same round: rejected
      await asUser(voter1, voter1Sid, async () => {
        await assert.rejects(
          db.query("select dircom_private.cast_vote($1, $2)", [roundId, voter2]),
          /Ya has emitido tu voto/,
        );
      });

      // 3. voter2 tries to vote for himself: rejected
      await asUser(voter2, voter2Sid, async () => {
        await assert.rejects(
          db.query("select dircom_private.cast_vote($1, $2)", [roundId, voter2]),
          /No puedes votar por ti mismo/,
        );
      });

      // 4. Admin tries to vote: rejected
      await asUser(adminId, adminSid, async () => {
        await assert.rejects(
          db.query("select dircom_private.cast_vote($1, $2)", [roundId, voter1]),
          /Solo los empleados activos pueden votar/,
        );
      });

      // 5. voter2 tries to vote for admin: rejected
      await asUser(voter2, voter2Sid, async () => {
        await assert.rejects(
          db.query("select dircom_private.cast_vote($1, $2)", [roundId, adminId]),
          /El candidato seleccionado no es valido/,
        );
      });

      // 6. Check anonymity and RLS
      await asUser(voter1, voter1Sid, async () => {
        // Can read their own ballot cast
        const ballots = (await db.query("select * from public.voting_ballots_cast")).rows;
        assert.equal(ballots.length, 1);
        assert.equal(ballots[0].voter_id, voter1);

        // Cannot read voting_votes (urna secreta)
        await assert.rejects(
          db.query("select * from public.voting_votes"),
          /permission denied/,
        );
      });

      // 7. Expired round: voting rejected
      const expiredRoundId = randomUUID();
      await db.query(
        "insert into public.voting_rounds(id, title, week_label, status, opens_at, closes_at) values($1, 'Ronda pasada', 'Semana 0', 'open', now() - interval '30 minutes', now() - interval '15 minutes')",
        [expiredRoundId],
      );
      await asUser(voter2, voter2Sid, async () => {
        await assert.rejects(
          db.query("select dircom_private.cast_vote($1, $2)", [expiredRoundId, voter1]),
          /El tiempo para votar ha finalizado/,
        );
      });
    },
  );
  await t.test(
    "actividades rapidas: lectura para miembros activos y escritura protegida",
    async () => {
      const emp1 = await account("act_user1");
      const sid1 = await session(emp1);
      const emp2 = await account("act_user2");
      const actId = randomUUID();
      const msgId = randomUUID();

      await db.query(
        "insert into public.activities(id, title, category, description, creator_id, status) values($1, 'Pedido empanadas', 'food', 'Anotar pedidos', $2, 'open')",
        [actId, emp2],
      );
      await db.query(
        "insert into public.activity_messages(id, activity_id, author_id, text) values($1, $2, $3, '4 de pollo')",
        [msgId, actId, emp2],
      );

      // Active member can read activities and messages
      await asUser(emp1, sid1, async () => {
        const acts = (await db.query("select * from public.activities")).rows;
        assert.equal(acts.length, 1);
        assert.equal(acts[0].title, "Pedido empanadas");

        const msgs = (await db.query("select * from public.activity_messages")).rows;
        assert.equal(msgs.length, 1);
        assert.equal(msgs[0].text, "4 de pollo");

        // Direct client insert without service_role is rejected
        await assert.rejects(
          db.query(
            "insert into public.activities(title, category, description, creator_id) values('Hack', 'food', 'Test', $1)",
            [emp1],
          ),
          /permission denied/,
        );
      });
    },
  );

  await t.test(
    "registro de cafe: lectura para miembros activos y escritura protegida",
    async () => {
      const emp1 = await account("coffee_user1");
      const sid1 = await session(emp1);
      const emp2 = await account("coffee_user2");
      const deliveryId = randomUUID();

      await db.query(
        "insert into public.coffee_deliveries(id, employee_id, quantity, delivery_date, note, registered_by) values($1, $2, 1, '2026-11-02', 'Café especial', $3)",
        [deliveryId, emp2, root],
      );

      // Miembro activo lee entregas; las vistas de miembros son solo de backend.
      await asUser(emp1, sid1, async () => {
        const deliveries = (await db.query("select * from public.coffee_deliveries")).rows;
        assert.equal(deliveries.length, 1);
        assert.equal(deliveries[0].note, "Café especial");

        await assert.rejects(db.query("select * from public.coffee_members"), /permission denied/);
        await assert.rejects(db.query("select * from public.active_employees"), /permission denied/);

        // Inserción directa rechazada por falta de permisos en authenticated
        await assert.rejects(
          db.query(
            "insert into public.coffee_deliveries(employee_id, quantity, registered_by) values($1, 1, $2)",
            [emp1, emp1],
          ),
          /permission denied/,
        );
      });

      // The trusted backend can read the same active employee fields without
      // changing authenticated users' column permissions on profiles.
      await db.exec("set role service_role");
      try {
        const members = (await db.query("select * from public.coffee_members")).rows;
        assert.ok(members.length >= 2);
        assert.ok(!members.some((m) => m.id === root));
        const candidates = (await db.query("select * from public.active_employees")).rows;
        assert.ok(candidates.length >= 2);
        assert.ok(!candidates.some((m) => m.id === root));
      } finally { await db.exec("reset role"); }

      // Anon no puede leer entregas ni miembros de café
      await db.exec("set role anon");
      try {
        await assert.rejects(
          db.query("select * from public.coffee_deliveries"),
          /permission denied/,
        );
        await assert.rejects(
          db.query("select * from public.coffee_members"),
          /permission denied/,
        );
        await assert.rejects(
          db.query("select * from public.active_employees"),
          /permission denied/,
        );
      } finally {
        await db.exec("reset role");
      }
    },
  );
  await t.test("revelacion: permisos, cierre, recuento y publicaciones repetidas", async () => {
    const voter = await account("live_voter");
    const candidate = await account("live_candidate");
    const voterSession = await session(voter);
    const adminSession = await session(root);
    const roundId = randomUUID();
    await db.query("insert into public.voting_rounds(id,title,week_label,opens_at,closes_at) values($1,'Prueba en directo','Semana live',clock_timestamp() - interval '1 minute',clock_timestamp() + interval '15 minutes')", [roundId]);
    await asUser(voter, voterSession, async () => {
      await assert.rejects(db.query("select public.dircom_close_voting_round($1)", [roundId]), /administrador/);
      await assert.rejects(db.query("select public.dircom_publish_voting_results($1)", [roundId]), /administrador/);
      await db.query("select public.cast_vote($1,$2)", [roundId, candidate]);
    });
    await asUser(root, adminSession, async () => {
      await assert.rejects(db.query("select public.dircom_publish_voting_results($1)", [roundId]), /cerrar/);
      await db.query("select public.dircom_close_voting_round($1)", [roundId]);
    });
    const late = await account("live_late");
    const lateSession = await session(late);
    await asUser(late, lateSession, async () => {
      await assert.rejects(db.query("select public.cast_vote($1,$2)", [roundId, candidate]), /abierta/);
    });
    await asUser(root, adminSession, async () => {
      const first = (await db.query("select public.dircom_publish_voting_results($1) as at", [roundId])).rows[0].at;
      const second = (await db.query("select public.dircom_publish_voting_results($1) as at", [roundId])).rows[0].at;
      assert.equal(String(first), String(second));
      const round = (await db.query("select *, reveal_at > clock_timestamp() + interval '8 seconds' as future from public.voting_rounds where id=$1", [roundId])).rows[0];
      assert.equal(round.status, "published");
      assert.equal(round.future, true);
      assert.equal(round.winner_id, candidate);
      assert.equal(round.podium[0].votes, 1);
      assert.equal(round.podium[0].position, 1);
      await assert.rejects(db.query("select public.dircom_close_voting_round($1)", [roundId]), /publicada/);
    });
    await asUser(voter, voterSession, async () => {
      await assert.rejects(db.query("select * from public.voting_votes"), /permission denied/);
      assert.equal((await db.query("select reveal_at from public.voting_rounds where id=$1", [roundId])).rows.length, 1);
    });
    await db.exec("set role anon");
    try {
      await assert.rejects(db.query("select public.dircom_publish_voting_results($1)", [roundId]), /permission denied/);
    } finally { await db.exec("reset role"); }
  });

  await t.test("revelacion sin votos conserva podio vacio y no inventa ganador", async () => {
    const roundId = randomUUID();
    const adminSession = await session(root);
    await db.query("insert into public.voting_rounds(id,title,week_label,status,opens_at,closes_at) values($1,'Sin votos','Semana vacia','closed',clock_timestamp() - interval '2 minutes',clock_timestamp() - interval '1 minute')", [roundId]);
    await asUser(root, adminSession, async () => {
      await db.query("select public.dircom_publish_voting_results($1)", [roundId]);
      const round = (await db.query("select * from public.voting_rounds where id=$1", [roundId])).rows[0];
      assert.equal(round.winner_id, null);
      assert.deepEqual(round.podium, []);
    });
  });

  await t.test("vistas: sin definer, sin escritura heredada y sin ampliar columnas privadas", async () => {
    const views = await db.query("select relname, reloptions from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='v'");
    assert.equal(views.rows.length, 3);
    for (const view of views.rows) {
      assert.ok(view.reloptions?.includes("security_invoker=true"), view.relname);
      for (const role of ["anon", "authenticated"]) {
        for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
          const result = await db.query("select has_table_privilege($1,$2,$3) as allowed", [role, "public."+view.relname, privilege]);
          assert.equal(result.rows[0].allowed, false, role+" "+privilege+" "+view.relname);
        }
      }
    }
    const member = await account("secure_view_user");
    const memberSession = await session(member);
    await asUser(member, memberSession, async () => {
      assert.ok((await db.query("select * from public.employee_directory")).rows.length > 0);
      for (const column of ["username", "role", "is_active", "created_at", "updated_at"]) {
        await assert.rejects(db.query("select "+column+" from public.profiles"), /permission denied/);
      }
      await assert.rejects(db.query("select * from public.active_employees"), /permission denied/);
      await assert.rejects(db.query("select * from public.coffee_members"), /permission denied/);
    });
    await db.query("delete from auth.sessions where id=$1", [memberSession]);
    await asUser(member, memberSession, async () => {
      assert.equal((await db.query("select * from public.employee_directory")).rows.length, 0);
      await assert.rejects(db.query("select * from public.active_employees"), /permission denied/);
      await assert.rejects(db.query("select * from public.coffee_members"), /permission denied/);
    });
    // A disabled employee is excluded even from the backend-only filtered views.
    await db.query("update public.profiles set is_active=false where id=$1", [member]);
    await db.exec("set role service_role");
    try {
      for (const view of ["active_employees", "coffee_members"]) {
        const result = await db.query("select * from public."+view+" where id=$1", [member]);
        assert.equal(result.rows.length, 0);
      }
    } finally { await db.exec("reset role"); }
  });

  await t.test("inventario: tablas public con RLS, wrappers invoker y search_path fijo", async () => {
    const tables = await db.query("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity");
    assert.deepEqual(tables.rows, []);
    const definer = await db.query("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef");
    assert.deepEqual(definer.rows, []);
    const mutable = await db.query("select n.nspname,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','dircom_private') and p.prokind='f' and not exists(select 1 from unnest(p.proconfig) setting where setting like 'search_path=%')");
    assert.deepEqual(mutable.rows, []);
  });

  await t.test("auditoria SQL de solo lectura: sin hallazgos en el esquema corregido", async () => {
    const sql = await readFile(new URL("../scripts/audit-database-security.sql", import.meta.url), "utf8");
    const result = await db.query(sql);
    assert.deepEqual(result.rows, []);
    // Prove that the audit also finds the original view flags and inherited
    // grants, including column-only grants. Roll back this local simulation.
    await db.transaction(async (tx) => {
      await tx.exec(`
        savepoint insecure_views;
        alter view public.active_employees set (security_invoker=false);
        alter view public.coffee_members set (security_invoker=false);
        grant select, update on public.active_employees, public.coffee_members to authenticated;
        grant update(first_name) on public.employee_directory to authenticated;
        grant select(id) on public.coffee_members to anon;
      `);
      const findings = (await tx.query(sql)).rows;
      for (const entity of ["public.active_employees", "public.coffee_members"]) {
        assert.ok(findings.some((row) => row.check_name === "security_definer_view" && row.entity === entity));
        assert.ok(findings.some((row) => row.check_name === "client_write_grant_on_view" && row.entity === entity));
      }
      assert.ok(findings.some((row) => row.check_name === "client_write_grant_on_view" && row.entity === "public.employee_directory"));
      assert.ok(findings.some((row) => row.check_name === "anon_select_grant" && row.entity === "public.coffee_members"));
      await tx.exec("rollback to savepoint insecure_views");
    });
    assert.deepEqual((await db.query(sql)).rows, []);
  });

  await t.test(
    "consentimiento legal: registro seguro, auditoria y permisos",
    async () => {
      const emp1 = await account("consent_user1");
      const sid1 = await session(emp1);

      // Anon no puede registrar consentimiento
      await db.exec("set role anon");
      try {
        await assert.rejects(
          db.query("select public.dircom_record_consent('v1', 'test-agent')"),
          /permission denied/,
        );
      } finally {
        await db.exec("reset role");
      }

      // Empleado activo registra su consentimiento
      await asUser(emp1, sid1, async () => {
        const result = (await db.query("select public.dircom_record_consent('v1', 'Mozilla/5.0 Test')")).rows;
        assert.equal(result[0].dircom_record_consent, true);

        // Intento de escritura directa a logs de consentimiento rechazado
        await assert.rejects(
          db.query(
            "insert into dircom_private.consent_logs (user_id, signer_name) values ($1, 'Hacker')",
            [emp1],
          ),
          /permission denied/,
        );
      });

      // Verificamos que el perfil tenga las columnas actualizadas
      const profileRows = (await db.query("select * from public.profiles where id = $1", [emp1])).rows;
      assert.equal(profileRows.length, 1);
      assert.ok(profileRows[0].consent_accepted_at !== null);
      assert.equal(profileRows[0].consent_version, "v1");

      // Verificamos que se haya creado el registro de auditoría en dircom_private
      const logRows = (await db.query("select * from dircom_private.consent_logs where user_id = $1", [emp1])).rows;
      assert.equal(logRows.length, 1);
      assert.equal(logRows[0].consent_version, "v1");
      assert.equal(logRows[0].user_agent, "Mozilla/5.0 Test");
    },
  );

  await t.test(
    "tablon de anuncios: permisos, insercion, lectura y cierre",
    async () => {
      const emp1 = await account("anunciante1");
      const sid1 = await session(emp1);
      const emp2 = await account("anunciante2");
      const sid2 = await session(emp2);

      let announcementId;

      // Anunciante 1 crea un anuncio
      await asUser(emp1, sid1, async () => {
        const res = await db.query(
          "insert into public.announcements (title, description, tone, creator_id) values ($1, $2, $3, $4) returning id",
          ["¡SE ACABÓ EL CAFÉ!", "Por favor comprar más", "coffee", emp1],
        );
        announcementId = res.rows[0].id;
        assert.ok(announcementId);
      });

      // Anunciante 2 puede leer los anuncios activos
      await asUser(emp2, sid2, async () => {
        const rows = (await db.query("select * from public.announcements where status = 'active'")).rows;
        assert.equal(rows.length, 1);
        assert.equal(rows[0].title, "¡SE ACABÓ EL CAFÉ!");
        assert.equal(rows[0].tone, "coffee");

        // Cualquier usuario activo puede cerrar el anuncio (marcar como resuelto)
        await db.query(
          "update public.announcements set status = 'closed', closed_by = $1, closed_at = now() where id = $2",
          [emp2, announcementId],
        );
      });

      // Verificamos que el anuncio ya no esté en los activos
      await asUser(emp1, sid1, async () => {
        const activeRows = (await db.query("select * from public.announcements where status = 'active'")).rows;
        assert.equal(activeRows.length, 0);

        const closedRows = (await db.query("select * from public.announcements where id = $1", [announcementId])).rows;
        assert.equal(closedRows[0].status, "closed");
        assert.equal(closedRows[0].closed_by, emp2);
      });
    },
  );

});
