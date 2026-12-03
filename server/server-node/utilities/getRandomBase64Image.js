const fs = require("fs");
const path = require("path");

function getRandomBase64Image(station) {
    const imageFiles = [
        path.join(__dirname, `../src/poadcastImgs/${station}1.png`),
        path.join(__dirname, `../src/poadcastImgs/${station}2.png`),
        path.join(__dirname, `../src/poadcastImgs/${station}3.png`)
    ];
    
    const randomImagePath = imageFiles[Math.floor(Math.random() * 3)];
    
    try {
        const imageBuffer = fs.readFileSync(randomImagePath);
        return `data:image/jpeg;base64,${imageBuffer.toString("base64")}`;
    } catch (error) {
        console.error(`❌ Error reading image for ${station}:`, error);
        return null;
    }
}

module.exports = { getRandomBase64Image };
