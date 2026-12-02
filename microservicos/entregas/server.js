const express = require("express");
const axios = require("axios");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const connectDB = require("./db");

const STATUS = ["PREPARANDO", "ENVIADO", "EM_TRANSITO", "ENTREGUE", "CANCELADO"];
const entregaSchema = new mongoose.Schema({
    pedido_id: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    endereco: { type: String, required: true, trim: true },
    status: { type: String, enum: STATUS, default: "PREPARANDO", required: true },
    codigo_rastreio: { type: String, default: randomUUID, required: true, immutable: true }
}, { timestamps: true });

const Entrega = mongoose.model("Entrega", entregaSchema);
const idValido = id => typeof id === "string" && /^[a-f\d]{24}$/i.test(id);

async function prepararBanco(model = Entrega) {
    // Aguarda o índice único antes de aceitar cadastros concorrentes.
    await model.init();
    // Entregas anteriores à integração recebem um rastreio persistido e estável.
    const semRastreio = { codigo_rastreio: { $exists: false } };
    for await (const entrega of model.collection.find(semRastreio, { projection: { _id: 1 } })) {
        await model.collection.updateOne(
            { _id: entrega._id, ...semRastreio },
            { $set: { codigo_rastreio: randomUUID() } }
        );
    }
}

function criarApp({ model = Entrega, pedidosUrl = process.env.PEDIDOS_URL || "http://localhost:3002" } = {}) {
    const app = express();
    app.use(express.json());
    app.use((erro, req, res, next) => {
        if (erro.type === "entity.parse.failed") return res.status(400).json({ erro: "JSON inválido" });
        next(erro);
    });

    app.get("/entregas", async (req, res) => {
        try {
            res.json(await model.find().sort({ _id: 1 }));
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao buscar entregas" });
        }
    });

    app.post("/entregas", async (req, res) => {
        const { pedidoId: camelId, pedido_id: snakeId, endereco } = req.body || {};
        const pedidoId = camelId ?? snakeId;
        if (camelId !== undefined && snakeId !== undefined && camelId !== snakeId) {
            return res.status(400).json({ erro: "pedidoId e pedido_id devem identificar o mesmo pedido" });
        }
        if (!idValido(pedidoId) || typeof endereco !== "string" || !endereco.trim()) {
            return res.status(400).json({ erro: "pedidoId válido e endereco são obrigatórios" });
        }

        // A referência é validada via HTTP, sem acessar o banco de Pedidos.
        try {
            await axios.get(`${pedidosUrl}/pedidos/${pedidoId}`, { timeout: 3000 });
        } catch (erro) {
            if (erro.response?.status === 404) {
                return res.status(400).json({ erro: "Pedido não encontrado" });
            }
            return res.status(503).json({ erro: "Serviço de Pedidos indisponível" });
        }

        try {
            const entrega = await model.create({
                pedido_id: pedidoId,
                endereco: endereco.trim(),
                status: "PREPARANDO"
            });
            res.status(201).json(entrega);
        } catch (erro) {
            if (erro.code === 11000) {
                return res.status(409).json({ erro: "Já existe uma entrega para este pedido" });
            }
            res.status(500).json({ erro: "Erro ao criar entrega" });
        }
    });

    app.get("/entregas/pedido/:pedidoId", async (req, res) => {
        if (!idValido(req.params.pedidoId)) {
            return res.status(400).json({ erro: "ID de pedido inválido" });
        }
        try {
            const entrega = await model.findOne({ pedido_id: req.params.pedidoId });
            if (!entrega) return res.status(404).json({ erro: "Entrega não encontrada" });
            res.json(entrega);
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao buscar entrega" });
        }
    });

    app.get("/entregas/:id", async (req, res) => {
        if (!idValido(req.params.id)) {
            return res.status(400).json({ erro: "ID de entrega inválido" });
        }
        try {
            const entrega = await model.findById(req.params.id);
            if (!entrega) {
                return res.status(404).json({ erro: "Entrega não encontrada" });
            }
            res.json(entrega);
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao buscar entrega" });
        }
    });

    const atualizarStatus = async (req, res) => {
        if (!idValido(req.params.id)) {
            return res.status(400).json({ erro: "ID de entrega inválido" });
        }
        const { status } = req.body || {};
        if (!STATUS.includes(status)) {
            return res.status(400).json({ erro: "Status inválido", statusPermitidos: STATUS });
        }
        try {
            const entrega = await model.findByIdAndUpdate(
                req.params.id,
                { $set: { status } },
                { new: true, runValidators: true }
            );
            if (!entrega) {
                return res.status(404).json({ erro: "Entrega não encontrada" });
            }
            res.json(entrega);
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao atualizar status da entrega" });
        }
    };
    app.patch("/entregas/:id/status", atualizarStatus);
    app.put("/entregas/:id/status", atualizarStatus);

    return app;
}

if (require.main === module) {
    const port = process.env.PORT || 3003;
    connectDB().then(async () => {
        await prepararBanco();
        criarApp().listen(port, () => console.log(`Entregas rodando na porta ${port}`));
    }).catch(erro => {
        console.error("Erro ao iniciar Entregas:", erro.message);
        process.exit(1);
    });
}

module.exports = { criarApp, Entrega, prepararBanco };
