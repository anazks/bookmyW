const fs = require('fs');
const path = require('path');

const excludeDirs = ['node_modules', '.git', 'uploads', 'swaggerDocs'];

function walkSync(dir, filelist = []) {
  fs.readdirSync(dir).forEach(file => {
    const dirFile = path.join(dir, file);
    if (fs.statSync(dirFile).isDirectory()) {
      if (!excludeDirs.includes(file)) {
        filelist = walkSync(dirFile, filelist);
      }
    } else {
      if (file.endsWith('.js')) {
        filelist.push(dirFile);
      }
    }
  });
  return filelist;
}

const allJsFiles = walkSync('c:/Users/digital techonoliges/Desktop/CarWash/BookMyCutsApp');

const replacements = [
  { regex: /BarbarModel\.js/g, replace: 'WasherModel.js' },
  { regex: /BarbarModel/g, replace: 'WasherModel' },
  { regex: /Barbar/g, replace: 'Washer' },
  { regex: /Barabar/g, replace: 'Washer' },
  { regex: /addBarber/g, replace: 'addWasher' },
  { regex: /DeleteBarber/g, replace: 'DeleteWasher' },
  { regex: /viewSingleShopBarbers/g, replace: 'viewSingleShopWashers' },
  { regex: /ViewAllBarbers/g, replace: 'ViewAllWashers' },
  { regex: /viewMyBarbers/g, replace: 'viewMyWashers' },
  { regex: /updateBarber/g, replace: 'updateWasher' },
  { regex: /deleteBarber/g, replace: 'deleteWasher' },
  { regex: /fetchBarbersbyShop/g, replace: 'fetchWashersbyShop' },
  { regex: /createAsBarber/g, replace: 'createAsWasher' },
  { regex: /BarberName/g, replace: 'WasherName' },
  { regex: /barberName/g, replace: 'washerName' },
  { regex: /Barber/g, replace: 'Washer' },
  { regex: /barber/g, replace: 'washer' },
  { regex: /barbers/g, replace: 'washers' },
  { regex: /Barbers/g, replace: 'Washers' }
];

allJsFiles.forEach(filePath => {
  // don't try to rename this script itself
  if (filePath.includes('rename.js')) return;
  
  let content = fs.readFileSync(filePath, 'utf8');
  let original = content;
  replacements.forEach(r => {
    content = content.replace(r.regex, r.replace);
  });
  
  if (content !== original) {
    fs.writeFileSync(filePath, content, 'utf8');
    console.log(`Updated: ${filePath}`);
  }
});
