import puppeteer from 'puppeteer';

(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  
  page.on('console', msg => console.log('PAGE LOG:', msg.text()));
  page.on('pageerror', error => console.log('PAGE ERROR:', error.message));
  
  try {
    await page.goto('http://localhost:5173', { waitUntil: 'networkidle2' });
    
    // Wait a moment and click to switch mode
    await page.waitForSelector('#btn-dirac');
    await page.click('#btn-dirac');
    
    await new Promise(r => setTimeout(r, 2000));
  } catch (e) {
    console.log("Puppeteer Error:", e.message);
  } finally {
    await browser.close();
  }
})();
