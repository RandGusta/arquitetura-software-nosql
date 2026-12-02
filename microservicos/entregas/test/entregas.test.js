const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { criarApp, Entrega } = require("../server");

async function iniciar(app, t) {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("Entregas e Gateway: contrato HTTP e validação de Pedidos", async t => {
    const pedidoId = "507f1f77bcf86cd799439011";
    const ausenteId = "507f1f77bcf86cd799439012";
    const registros = new Map();
    let consultas = 0;
    let respostaPedido = 200;
    let falhaBanco = false;

    // Substitui somente a persistência; Pedidos e Gateway usam HTTP real.
    const model = {
        async create(dados) {
            if (falhaBanco) throw new Error("Banco indisponível");
            if ([...registros.values()].some(e => e.pedido_id === dados.pedido_id)) {
                throw Object.assign(new Error("Pedido duplicado"), { code: 11000 });
            }
            const entrega = new Entrega(dados).toObject();
            entrega._id = entrega._id.toString();
            entrega.pedido_id = entrega.pedido_id.toString();
            registros.set(entrega._id, entrega);
            return entrega;
        },
        find() {
            return { sort: async () => {
                if (falhaBanco) throw new Error("Banco indisponível");
                return [...registros.values()];
            } };
        },
        async findById(id) {
            if (falhaBanco) throw new Error("Banco indisponível");
            return registros.get(id) || null;
        },
        async findOne({ pedido_id }) {
            if (falhaBanco) throw new Error("Banco indisponível");
            return [...registros.values()].find(e => e.pedido_id === pedido_id) || null;
        },
        async findByIdAndUpdate(id, update) {
            if (falhaBanco) throw new Error("Banco indisponível");
            const entrega = registros.get(id);
            if (!entrega) return null;
            Object.assign(entrega, update.$set);
            return entrega;
        }
    };

    const pedidos = await iniciar((req, res) => {
        consultas++;
        assert.equal(req.method, "GET");
        assert.equal(req.url, `/pedidos/${pedidoId}`);
        res.writeHead(respostaPedido, { "Content-Type": "application/json" });
        res.end(JSON.stringify(respostaPedido === 200 ? { _id: pedidoId } : { erro: "Falha" }));
    }, t);
    const entregas = await iniciar(criarApp({ model, pedidosUrl: pedidos.url }), t);
    const originalUrl = process.env.ENTREGAS_URL;
    process.env.ENTREGAS_URL = entregas.url;
    t.after(() => {
        if (originalUrl === undefined) delete process.env.ENTREGAS_URL;
        else process.env.ENTREGAS_URL = originalUrl;
    });
    const gateway = await iniciar(require("../../gateway/server"), t);

    async function requisitar(path = "", method = "GET", body) {
        const resposta = await fetch(`${gateway.url}/entregas${path}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: resposta.status, body: await resposta.json() };
    }

    let entregaId;
    await t.test("lista vazia", async () => {
        assert.deepEqual(await requisitar(), { status: 200, body: [] });
    });
    await t.test("recusa dados inválidos sem consultar Pedidos", async () => {
        for (const body of [{}, { pedidoId: "inválido", endereco: "Rua A" }, { pedidoId, endereco: " " }]) {
            assert.equal((await requisitar("", "POST", body)).status, 400);
        }
        assert.equal(consultas, 0);
        assert.equal(registros.size, 0);
    });
    await t.test("pedido inexistente impede cadastro", async () => {
        respostaPedido = 404;
        const resposta = await requisitar("", "POST", { pedidoId, endereco: "Rua A" });
        assert.equal(resposta.status, 400);
        assert.equal(resposta.body.erro, "Pedido não encontrado");
        assert.equal(registros.size, 0);
    });
    await t.test("falha de Pedidos retorna 503 sem gravar", async () => {
        respostaPedido = 500;
        assert.equal((await requisitar("", "POST", { pedidoId, endereco: "Rua A" })).status, 503);
        assert.equal(registros.size, 0);
        respostaPedido = 200;
    });
    await t.test("cria após consultar Pedidos, sempre em PREPARANDO", async () => {
        const antes = consultas;
        const resposta = await requisitar("", "POST", {
            pedidoId, endereco: "  Rua A, 123  ", status: "ENTREGUE"
        });
        assert.equal(resposta.status, 201);
        assert.equal(consultas, antes + 1);
        assert.equal(resposta.body.pedido_id, pedidoId);
        assert.equal(resposta.body.endereco, "Rua A, 123");
        assert.equal(resposta.body.status, "PREPARANDO");
        assert.match(resposta.body.codigo_rastreio, /^[a-f\d-]{36}$/i);
        entregaId = resposta.body._id;
    });
    await t.test("recusa duplicata com 409 e aceita pedido_id como referência", async () => {
        assert.equal((await requisitar("", "POST", { pedido_id: pedidoId, endereco: "Rua B" })).status, 409);
        assert.equal(registros.size, 1);
        assert.equal((await requisitar("", "POST", {
            pedidoId, pedido_id: ausenteId, endereco: "Rua B"
        })).status, 400);
    });
    await t.test("consulta entrega pelo pedido", async () => {
        assert.equal((await requisitar(`/pedido/${pedidoId}`)).body._id, entregaId);
        assert.equal((await requisitar(`/pedido/${ausenteId}`)).status, 404);
        assert.equal((await requisitar("/pedido/1")).status, 400);
    });
    await t.test("atualiza status por PUT e preserva rastreio", async () => {
        const rastreio = (await requisitar(`/${entregaId}`)).body.codigo_rastreio;
        const resposta = await requisitar(`/${entregaId}/status`, "PUT", {
            status: "PREPARANDO", codigo_rastreio: "alterado"
        });
        assert.equal(resposta.status, 200);
        assert.equal(resposta.body.codigo_rastreio, rastreio);
    });
    await t.test("lista e consulta entrega pelo ID", async () => {
        assert.equal((await requisitar()).body.length, 1);
        assert.equal((await requisitar(`/${entregaId}`)).body._id, entregaId);
    });
    await t.test("ID malformado retorna 400 e ID inexistente retorna 404", async () => {
        assert.equal((await requisitar("/inválido")).status, 400);
        assert.equal((await requisitar(`/${ausenteId}`)).status, 404);
        assert.equal((await requisitar("/inválido/status", "PATCH", { status: "ENVIADO" })).status, 400);
        assert.equal((await requisitar(`/${ausenteId}/status`, "PATCH", { status: "ENVIADO" })).status, 404);
    });
    await t.test("recusa status inválido sem alterar a entrega", async () => {
        for (const body of [{}, { status: "DESCONHECIDO" }, { status: ["ENVIADO"] }]) {
            assert.equal((await requisitar(`/${entregaId}/status`, "PATCH", body)).status, 400);
        }
        assert.equal((await requisitar(`/${entregaId}`)).body.status, "PREPARANDO");
    });
    await t.test("atualiza todos os estados e preserva pedido e endereço", async () => {
        for (const status of ["PREPARANDO", "ENVIADO", "EM_TRANSITO", "ENTREGUE", "CANCELADO"]) {
            const resposta = await requisitar(`/${entregaId}/status`, "PATCH", {
                status, pedido_id: ausenteId, endereco: "Outro endereço"
            });
            assert.equal(resposta.status, 200);
            assert.equal(resposta.body.status, status);
            assert.equal(resposta.body.pedido_id, pedidoId);
            assert.equal(resposta.body.endereco, "Rua A, 123");
        }
    });
    await t.test("falhas de persistência retornam 500", async () => {
        falhaBanco = true;
        assert.equal((await requisitar()).status, 500);
        assert.equal((await requisitar(`/${entregaId}`)).status, 500);
        assert.equal((await requisitar(`/pedido/${pedidoId}`)).status, 500);
        assert.equal((await requisitar(`/${entregaId}/status`, "PATCH", { status: "ENVIADO" })).status, 500);
        assert.equal((await requisitar("", "POST", { pedidoId, endereco: "Rua A" })).status, 500);
        falhaBanco = false;
    });
    await t.test("conexão recusada de Pedidos retorna 503 sem gravar", async () => {
        await new Promise(resolve => pedidos.server.close(resolve));
        const antes = registros.size;
        assert.equal((await requisitar("", "POST", { pedidoId, endereco: "Rua A" })).status, 503);
        assert.equal(registros.size, antes);
    });
    await t.test("Gateway retorna 503 quando Entregas está indisponível", async () => {
        await new Promise(resolve => entregas.server.close(resolve));
        const resposta = await requisitar();
        assert.equal(resposta.status, 503);
        assert.equal(resposta.body.erro, "Serviço de Entregas indisponível");
    });
});

test("schema MongoDB exige vínculo, endereço e enum de status", () => {
    const invalida = new Entrega({ status: "DESCONHECIDO" }).validateSync();
    assert.ok(invalida.errors.pedido_id);
    assert.ok(invalida.errors.endereco);
    assert.ok(invalida.errors.status);
    const entrega = new Entrega({ pedido_id: "507f1f77bcf86cd799439011", endereco: "Rua A" });
    assert.equal(entrega.validateSync(), undefined);
    assert.equal(entrega.status, "PREPARANDO");
    assert.ok(Entrega.schema.path("createdAt"));
    assert.ok(Entrega.schema.path("updatedAt"));
});
