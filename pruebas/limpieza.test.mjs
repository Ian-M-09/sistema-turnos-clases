// Ejecutar con node --test pruebas/limpieza.test.mjs. Todas las llamadas son simuladas.
import assert from "node:assert/strict";
import test from "node:test";

test("Limpieza cuenta y borra una sola vez los archivos de un pago de tres fechas", async t => {
    const origen = "http://127.0.0.1:1";
    const reservas = ["a", "b", "c"].map(reserva_id => ({ reserva_id }));
    const archivos = reservas.flatMap(({ reserva_id }) =>
        ["comprobantes", "apuntes"].map(bucket => ({
            bucket, nombre: "ejemplo.pdf", bytes: 1048576, reserva_id,
        }))
    );
    const cambios = [];
    t.mock.method(globalThis, "fetch", async (url, opciones) => {
        const { origin, pathname, searchParams } = new URL(url);
        assert.equal(origin, origen);
        if (pathname.endsWith("/mi_profesor_id")) return Response.json(1);
        if (pathname.endsWith("/reservas_para_limpiar")) return Response.json(reservas);
        if (pathname.endsWith("/archivos_para_limpiar")) return Response.json(archivos);
        if (opciones.method === "HEAD") return new Response(null, { headers: { "Content-Range": "*/1" } });
        if (pathname.startsWith("/storage/v1/object/")) {
            cambios.push([opciones.method, pathname, JSON.parse(opciones.body).prefixes]);
            return Response.json([]);
        }
        cambios.push([opciones.method, pathname, searchParams.get("reserva_id") ?? searchParams.get("id")]);
        return new Response(null, { status: 204 });
    });
    process.env.NEXT_PUBLIC_SUPABASE_URL = origen;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-prueba";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "servicio-prueba";
    const { GET, POST } = await import("../src/app/api/limpieza/route.js");
    const solicitud = new Request(origen, { headers: { Authorization: "Bearer prueba" } });
    assert.equal((await POST(new Request(origen))).status, 401);
    const resumen = { reservas: 3, archivosDeReservas: 2, huerfanos: 0, chats: 1, megas: 2 };
    assert.deepEqual(await (await GET(solicitud)).json(), resumen);
    assert.deepEqual(cambios, []);
    assert.deepEqual(await (await POST(solicitud)).json(), resumen);
    assert.deepEqual(cambios, [
        ["DELETE", "/storage/v1/object/comprobantes", ["ejemplo.pdf"]],
        ["DELETE", "/storage/v1/object/apuntes", ["ejemplo.pdf"]],
        ["DELETE", "/rest/v1/chats", "in.(a,b,c)"],
        ["PATCH", "/rest/v1/reservas", "in.(a,b,c)"],
    ]);
});
