const mongoose = require("mongoose");

async function connectDB() {
    if (!process.env.DATABASE_URL) {
        throw new Error("A variável DATABASE_URL é obrigatória");
    }

    await mongoose.connect(process.env.DATABASE_URL, {
        serverSelectionTimeoutMS: 5000
    });
    console.log("MongoDB de Entregas conectado com sucesso");
}

module.exports = connectDB;
