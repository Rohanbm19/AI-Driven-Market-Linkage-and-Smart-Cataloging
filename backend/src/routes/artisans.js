import { requireAuth, requireArtisan } from '../middleware/auth.js';
import express from 'express';
import { supabase, isSupabaseConfigured } from '../config/supabase.js';
import { translateArtisan } from '../services/artisanTranslationService.js';

const router = express.Router();

let localArtisansStore = [
  {
    id: 'art-1',
    name: 'Shankar Das',
    craft: 'Terracotta & Alluvial Clay Sculpting',
    region: 'Bishnupur, West Bengal',
    experience: '28 years',
    bio: 'Third-generation terracotta master craftsman honored with State Handicrafts Merit Award. Dedicated to keeping Bishnupur temple terracotta motifs alive in modern functional art.',
    avatar: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&w=400&q=80',
    rating: 4.9,
    total_sales: 342,
    is_verified: true,
    badges: ['Master Craftsman', 'Fair Trade Certified', 'GI Custodian']
  }
];

// POST /api/artisans/register - Self-service artisan registration & profile creation
router.post('/register', requireAuth, async (req, res) => {
  try {
    const {
      full_name = '',
      studio_name = '',
      craft = '',
      region = '',
      experience = '',
      bio = '',
      avatar = ''
    } = req.body || {};

    const resolvedFullName = (full_name || req.user.user_metadata?.full_name || '').trim();
    const resolvedStudioName = (studio_name || req.user.user_metadata?.studio_name || resolvedFullName || 'My Studio').trim();

    if (!resolvedFullName || !resolvedStudioName) {
      return res.status(400).json({ error: 'Full name and studio name are required.' });
    }

    // Upsert into public.profiles using admin client
    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .upsert({
        id: req.user.id,
        role: 'artisan',
        requested_role: 'artisan',
        full_name: resolvedFullName,
        studio_name: resolvedStudioName
      })
      .select()
      .single();

    if (profileErr) {
      return res.status(400).json({ error: `Failed to create artisan profile: ${profileErr.message}` });
    }

    // Upsert into public.artisans
    const { data: artisan, error: artisanErr } = await supabase
      .from('artisans')
      .upsert({
        id: req.user.id,
        name: resolvedStudioName,
        craft: craft.trim(),
        region: region.trim(),
        experience: experience.trim(),
        bio: bio.trim(),
        avatar: avatar.trim()
      })
      .select()
      .single();

    if (artisanErr) {
      return res.status(400).json({ error: `Failed to create artisan studio: ${artisanErr.message}` });
    }

    // Sync auth.users user_metadata
    try {
      await supabase.auth.admin.updateUserById(req.user.id, {
        user_metadata: {
          ...req.user.user_metadata,
          role: 'artisan',
          requested_role: 'artisan',
          full_name: resolvedFullName,
          studio_name: resolvedStudioName
        }
      });
    } catch (metaErr) {
      console.warn('Could not sync user_metadata in auth.users:', metaErr.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Artisan registration completed successfully.',
      profile,
      artisan
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/artisans/sync-profile - Self-healing sync for authenticated users
router.post('/sync-profile', requireAuth, async (req, res) => {
  try {
    const isArtisanRequested = req.user.user_metadata?.requested_role === 'artisan'
      || req.user.user_metadata?.role === 'artisan';
    const role = isArtisanRequested ? 'artisan' : (req.user.user_metadata?.role || 'buyer');
    const fullName = (req.user.user_metadata?.full_name || '').trim();
    const studioName = (req.user.user_metadata?.studio_name || (role === 'artisan' ? (fullName || 'My Studio') : '')).trim();

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .upsert({
        id: req.user.id,
        role,
        requested_role: isArtisanRequested ? 'artisan' : 'buyer',
        full_name: fullName,
        studio_name: studioName
      })
      .select()
      .single();

    if (profileErr) {
      return res.status(400).json({ error: profileErr.message });
    }

    let artisan = null;
    if (role === 'artisan') {
      const { data: artData } = await supabase
        .from('artisans')
        .upsert({
          id: req.user.id,
          name: studioName || fullName || 'My Studio',
          craft: '',
          region: ''
        }, { onConflict: 'id', ignoreDuplicates: true })
        .select()
        .maybeSingle();
      artisan = artData;
    }

    return res.json({
      success: true,
      profile,
      artisan
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/artisans - List all artisans
router.get('/', async (req, res) => {
  try {
    if (isSupabaseConfigured()) {
      const { data, error } = await supabase.from('artisans').select('*');
      if (!error && Array.isArray(data) && data.length > 0) {
        return res.json(data);
      }
    }
    return res.json(localArtisansStore);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/artisans/:id - Get single artisan
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  const language = req.query.lang || 'en';
  try {
    let artisan = null;
    if (isSupabaseConfigured()) {
      const { data, error } = await supabase
        .from('artisans')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (!error && data) {
        artisan = data;
      }
    }

    if (!artisan) {
      artisan = localArtisansStore.find((a) => a.id === id);
    }

    if (!artisan) {
      artisan = localArtisansStore[0];
    }

    let localized = artisan;
    try {
      localized = await translateArtisan(artisan, language);
    } catch (transErr) {
      console.warn('Artisan translation failed, returning default:', transErr.message);
    }

    return res.json({ success: true, data: localized });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/artisans/:id - Update artisan studio profile (only owner)
router.put('/:id', requireAuth, async (req, res) => {
  if (req.params.id !== req.user.id) {
    return res.status(403).json({ error: 'You can only update your own studio.' });
  }
  const { name, craft, region, experience, bio, avatar } = req.body;
  const { data, error } = await supabase
    .from('artisans')
    .upsert({
      id: req.user.id,
      name,
      craft,
      region,
      experience,
      bio,
      avatar
    })
    .select()
    .single();

  if (error) return res.status(400).json({ error: error.message });
  return res.json({ success: true, data, savedInSupabase: true });
});

// POST /api/artisans - Create artisan studio
router.post('/', requireAuth, requireArtisan, async (req, res) => {
  const { name, craft, region, experience, bio, avatar } = req.body;
  const { data, error } = await supabase
    .from('artisans')
    .insert({
      id: req.user.id,
      name,
      craft,
      region,
      experience,
      bio,
      avatar
    })
    .select()
    .single();

  if (error) return res.status(400).json({ error: error.message });
  return res.status(201).json({ success: true, data, savedInSupabase: true });
});

export default router;
