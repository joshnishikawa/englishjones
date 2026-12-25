const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const vocabulary = require('../public/vocabulary.js');
const db = require('../config/db.js');

// Rate limiter for link creation (30 requests/minute per IP)
const linkCreateLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' }
});

router.post('/:activity', linkCreateLimiter, async(req, res)=>{
  try{
    if ( !valid(req.params.activity, req.body) ) throw '404';
    let activity = req.params.activity;

    let params = req.body;
    let deck = params.deck;
    delete params.deck;
    let deckType = params.deckType;
    delete params.deckType;
    if (deckType != 'text'){ delete params.deckName; }

    for (let p in params){ // use only last value of any repeated params
      params[p] = Array.isArray(params[p]) ? params[p][params[p].length - 1] : params[p];
    }

    let querystring = new URLSearchParams(params).toString();

    if (deckType == "nolink"){ // expect deck to be an array of objects
      deck = maskDeckMeanings(JSON.parse(deck));
      res.render(`activities/vocab/${activity}`, {deckType, deck, query: params});
      return;
    }

    let link = '';
    let [rows, schema] = await db.query(`SELECT id FROM links 
                                         WHERE deckType=? 
                                         AND activity=? 
                                         AND deck= BINARY ?`, 
                                        [deckType, 
                                         activity,
                                         deck]);
    if (rows.length > 0) {
      link = rows[0].id;
    }
    else {
      let newrow = await db.query(`INSERT INTO links (deckType, activity, deck) 
                                   VALUES (?, ?, ?)`, 
                                  [deckType, activity, deck]);
      link = newrow[0].insertId;
    }
    res.redirect(`/vocab/${activity}/${link}?${querystring}`);
  }
  catch (err){
    if (err == '404') res.render('404');
    else res.status(500).render('error', { message: err.message || String(err), error: err });
    console.error(err);
  }
});


router.get('/:activity', (req, res) => {
  res.render('404');
});


router.get('/:activity/:id', async (req, res)=>{

  try{
    let activity = req.params.activity;
    if (!['bingo','flash','grid','match','recall','reveal','type','spell','speak','cloze','silly','penmanship','printcards','double','write','keidoro'].includes(activity)) throw '404';
    let id = req.params.id;
    let query = req.query;
    let deck = [];

    var [rows, schema] = await db.query(`SELECT * FROM links
                                         WHERE activity = ?
                                         AND id = ?`, 
                                        [activity, id]);
    if (rows.length == 0) throw '404';
    let deckType = rows[0].deckType;

    if (["text", "images"].includes(deckType)){
      deck = JSON.parse(rows[0].deck);
    }
    else{
      let ids = JSON.parse(rows[0].deck);
      rows = vocabulary.filter(item => ids.includes(item.id));
      // convert to array of objects
      deck = await rows.map( row => {
        return {id: row.id, word: row.word, meaning: row.meaning, image: row.image};
      });
      // put deck in the right order
      deck = deck.sort( (a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    }

    deck = maskDeckMeanings(deck);
    res.render(`activities/vocab/${req.params.activity}`, {deckType, deck, query});
  }
  catch(err ){
    if (err == '404') res.render('404');
    else res.status(500).render('error', { message: err.message || String(err), error: err });
    console.error(err);
  }
});


function maskMeaning(meaning, word) {
  if (!meaning || !word) return meaning;
  let out = meaning.replace(/\s*【(?:活用|複数|比較)】[^\n※]*/g, '');
  const base = word.replace(/\([^)]*\)/g, '').trim();
  if (!base) return out.trim();
  const forms = [base];
  if (/^[A-Za-z]{2,}$/.test(base)) {
    forms.push(base + 's', base + 'es', base + 'ed', base + 'ing');
    if (base.endsWith('y')) forms.push(base.slice(0, -1) + 'ies', base.slice(0, -1) + 'ied');
    if (base.endsWith('e')) forms.push(base + 'd', base.slice(0, -1) + 'ing');
  }
  const pat = forms.map(f => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  out = out.replace(new RegExp(`(?<![A-Za-z])(?:${pat})(?![A-Za-z])`, 'gi'), '___');
  return out.trim();
}

function maskDeckMeanings(deck) {
  if (!Array.isArray(deck)) return deck;
  return deck.map(item => (item && item.word && item.meaning)
    ? { ...item, meaning: maskMeaning(item.meaning, item.word) }
    : item
  );
}

function valid(activity, params){
  if ( !["bingo", "flash", "grid", "match", "recall", "reveal", "type", "spell", "speak", "cloze", "silly", "penmanship", "printcards", "double", "write", "keidoro"].includes(activity)) return false;
  if ( !params.deck ) {
    return false;
  }
  try{
    JSON.parse(params.deck);
  }
  catch(err){
    return false;
  }
  return true;
}


module.exports = router;