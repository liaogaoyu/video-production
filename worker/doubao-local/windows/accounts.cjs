const {createHash} = require('node:crypto');

function identity(label) {
  return label.trim().normalize('NFKC').replace(/\s+/g,' ').replace(/ (体验套餐|免费体验)$/u,'');
}

function accountsFor(labels, mappings) {
  const accounts = [];
  for (const label of new Set(labels)) {
    const id = identity(label);
    const known = mappings.find(a => a.label === label || a.previousLabel === label)
      || mappings.find(a => identity(a.label) === id);
    const numeric = /^用户(\d+)$/.exec(id);
    const quotaKey = known?.quotaKey || (numeric ? 'doubao-'+numeric[1] :
      'doubao-'+createHash('sha256').update(id).digest('hex').slice(0,32));
    accounts.push({...known,label,quotaKey});
  }
  return accounts;
}

module.exports = {accountsFor};
